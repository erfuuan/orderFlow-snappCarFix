import { hostname } from 'node:os';
import { randomUUID } from 'node:crypto';
import { DiagConsoleLogger, DiagLogLevel, diag } from '@opentelemetry/api';
import { ExportResultCode, W3CTraceContextPropagator } from '@opentelemetry/core';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { ExpressInstrumentation, ExpressLayerType } from '@opentelemetry/instrumentation-express';
import { HttpInstrumentation } from '@opentelemetry/instrumentation-http';
import { IORedisInstrumentation } from '@opentelemetry/instrumentation-ioredis';
import { PgInstrumentation } from '@opentelemetry/instrumentation-pg';
import { defaultResource, resourceFromAttributes } from '@opentelemetry/resources';
import { NodeSDK } from '@opentelemetry/sdk-node';
import {
  AlwaysOffSampler,
  AlwaysOnSampler,
  BatchSpanProcessor,
  ParentBasedSampler,
  TraceIdRatioBasedSampler,
  type ReadableSpan,
  type Sampler,
  type SpanExporter,
} from '@opentelemetry/sdk-trace';
import {
  ATTR_DEPLOYMENT_ENVIRONMENT_NAME,
  ATTR_SERVICE_INSTANCE_ID,
  ATTR_SERVICE_NAME,
  ATTR_SERVICE_VERSION,
} from '@opentelemetry/semantic-conventions';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { getAppMode } from '../../../common/app-mode.js';
import { normalizeHttpRoute } from '../metrics/http-route.js';
import {
  DEFAULT_BSP_EXPORT_TIMEOUT_MS,
  DEFAULT_BSP_MAX_EXPORT_BATCH_SIZE,
  DEFAULT_BSP_MAX_QUEUE_SIZE,
  DEFAULT_BSP_SCHEDULE_DELAY_MS,
  DEFAULT_OTLP_TIMEOUT_MS,
  DEFAULT_OTLP_TRACES_ENDPOINT,
  SENSITIVE_QUERY_PARAMS,
  SERVICE_VERSION,
  WORKER_ROLE_ATTRIBUTE,
} from './tracing.constants.js';

export type TracingStartOptions = {
  enabled?: boolean;
  exporter?: SpanExporter;
  serviceName?: string;
};

type StartedSdk = {
  sdk?: NodeSDK;
  processor?: BatchSpanProcessor;
};

let started = false;
let tracingEnabled = false;
let current: StartedSdk = {};
const instanceId = `${hostname()}-${process.pid}-${randomUUID()}`;

function envFlag(name: string, fallback: boolean): boolean {
  const value = process.env[name];
  if (value === undefined || value === '') return fallback;
  return value === 'true' || value === '1';
}

function envInt(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const parsed = Number(raw);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

function envRatio(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed >= 0 && parsed <= 1 ? parsed : fallback;
}

export function resolveTraceServiceName(): string {
  try {
    const mode = getAppMode();
    if (mode.backend && mode.workers.length > 0) return 'orderflow-all';
    if (mode.backend) return 'orderflow-api';
    if (mode.workers.length === 1) return `orderflow-worker-${mode.workers[0]}`;
    if (mode.workers.length > 1) return 'orderflow-all';
  } catch {
    // Tests and bootstrap without a process-mode flag still need a stable name.
  }
  return 'orderflow';
}

export function resolveWorkerRole(): string | undefined {
  try {
    const mode = getAppMode();
    if (mode.backend && mode.workers.length > 0) return 'all';
    if (mode.backend) return 'api';
    if (mode.workers.length === 1) return mode.workers[0];
    if (mode.workers.length > 1) return mode.workers.join(',');
  } catch {
    return undefined;
  }
  return undefined;
}

export function isTracingEnabled(): boolean {
  return tracingEnabled;
}

function shouldIgnoreIncoming(url: string | undefined): boolean {
  const path = (url ?? '').split('?')[0] ?? '';
  return (
    path === '/metrics' ||
    path.startsWith('/metrics/') ||
    path === '/api/v1/health' ||
    path.startsWith('/api/v1/health/')
  );
}

function isIncomingMessage(request: IncomingMessage | { url?: string }): request is IncomingMessage {
  return 'method' in request && 'headers' in request;
}

function renameHttpSpan(
  span: { updateName: (name: string) => void; setAttribute: (key: string, value: string | number) => void },
  request: IncomingMessage | { method?: string; url?: string },
  response?: ServerResponse | IncomingMessage,
): void {
  if (!isIncomingMessage(request)) return;
  const method = request.method || 'HTTP';
  const route = normalizeHttpRoute(request);
  span.updateName(`${method} ${route}`);
  span.setAttribute('http.route', route);
  if (response && 'statusCode' in response && typeof response.statusCode === 'number') {
    span.setAttribute('http.response.status_code', response.statusCode);
  }
}

class SafeTraceExporter implements SpanExporter {
  constructor(private readonly inner: SpanExporter) {}

  export(spans: ReadableSpan[], resultCallback: Parameters<SpanExporter['export']>[1]): void {
    try {
      this.inner.export(spans, (result) => {
        resultCallback(result);
      });
    } catch (error) {
      resultCallback({
        code: ExportResultCode.FAILED,
        error: error instanceof Error ? error : new Error('trace export failed'),
      });
    }
  }

  async shutdown(): Promise<void> {
    try {
      await this.inner.shutdown();
    } catch {
      // Collector shutdown must never fail process exit.
    }
  }

  async forceFlush(): Promise<void> {
    try {
      await this.inner.forceFlush?.();
    } catch {
      // Best-effort flush.
    }
  }
}

function loadRootEnv(): void {
  try {
    process.loadEnvFile(new URL('../../../../../.env', import.meta.url));
  } catch {
    // Missing .env is normal in Docker and tests; real environment variables still apply.
  }
}

export function startTracing(options: TracingStartOptions = {}): void {
  if (started) return;
  started = true;
  loadRootEnv();

  const enabled = options.enabled ?? envFlag('TRACING_ENABLED', true);
  tracingEnabled = enabled;
  if (!enabled) return;

  if (process.env.OTEL_LOG_LEVEL === 'debug') {
    diag.setLogger(new DiagConsoleLogger(), DiagLogLevel.DEBUG);
  }

  process.env.OTEL_METRICS_EXPORTER ??= 'none';
  process.env.OTEL_LOGS_EXPORTER ??= 'none';

  const endpoint = process.env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT || DEFAULT_OTLP_TRACES_ENDPOINT;
  const timeoutMillis = envInt('OTEL_EXPORTER_OTLP_TIMEOUT', DEFAULT_OTLP_TIMEOUT_MS);
  const exporter =
    options.exporter ??
    new SafeTraceExporter(
      new OTLPTraceExporter({
        url: endpoint,
        timeoutMillis,
      }),
    );

  const processor = new BatchSpanProcessor({
    exporter,
    maxQueueSize: envInt('OTEL_BSP_MAX_QUEUE_SIZE', DEFAULT_BSP_MAX_QUEUE_SIZE),
    maxExportBatchSize: envInt('OTEL_BSP_MAX_EXPORT_BATCH_SIZE', DEFAULT_BSP_MAX_EXPORT_BATCH_SIZE),
    scheduledDelayMillis: envInt('OTEL_BSP_SCHEDULE_DELAY', DEFAULT_BSP_SCHEDULE_DELAY_MS),
    exportTimeoutMillis: envInt('OTEL_BSP_EXPORT_TIMEOUT', DEFAULT_BSP_EXPORT_TIMEOUT_MS),
  });

  const sampler = resolveSampler();

  const serviceName = options.serviceName ?? resolveTraceServiceName();
  const role = resolveWorkerRole();
  const resource = defaultResource().merge(
    resourceFromAttributes({
      [ATTR_SERVICE_NAME]: serviceName,
      [ATTR_SERVICE_VERSION]: SERVICE_VERSION,
      [ATTR_SERVICE_INSTANCE_ID]: instanceId,
      [ATTR_DEPLOYMENT_ENVIRONMENT_NAME]: process.env.NODE_ENV || 'development',
      ...(role ? { [WORKER_ROLE_ATTRIBUTE]: role } : {}),
    }),
  );

  const sdk = new NodeSDK({
    resource,
    sampler,
    spanProcessors: [processor],
    metricReaders: [],
    logRecordProcessors: [],
    textMapPropagator: new W3CTraceContextPropagator(),
    instrumentations: [
      new HttpInstrumentation({
        ignoreIncomingRequestHook: (request) => shouldIgnoreIncoming(request.url),
        ignoreOutgoingRequestHook: (request) => {
          const host = `${request.hostname ?? ''}${request.path ?? ''}`;
          return host.includes('4318') || host.includes('/v1/traces');
        },
        redactedQueryParamsServer: SENSITIVE_QUERY_PARAMS,
        startIncomingSpanHook: (request) => ({
          'http.request.method': request.method || 'HTTP',
        }),
        applyCustomAttributesOnSpan: (span, request, response) => {
          renameHttpSpan(span, request, response);
        },
      }),
      new ExpressInstrumentation({
        ignoreLayersType: [ExpressLayerType.MIDDLEWARE, ExpressLayerType.ROUTER, ExpressLayerType.REQUEST_HANDLER],
      }),
      new PgInstrumentation({
        enhancedDatabaseReporting: false,
        requireParentSpan: true,
        ignoreConnectSpans: true,
        requestHook: (span, queryInfo) => {
          const verb = queryInfo.query.text.trim().split(/\s+/)[0]?.toUpperCase() || 'QUERY';
          span.updateName(`pg.query:${verb}`);
          span.setAttribute('db.query.text', verb);
        },
      }),
      new IORedisInstrumentation({
        requireParentSpan: true,
        dbStatementSerializer: (cmdName) => cmdName,
      }),
    ],
  });

  try {
    sdk.start();
    current = { sdk, processor };
  } catch {
    tracingEnabled = false;
    current = {};
  }
}

function resolveSampler(): Sampler {
  const samplerArg = envRatio('OTEL_TRACES_SAMPLER_ARG', 1);
  const samplerName = process.env.OTEL_TRACES_SAMPLER || 'parentbased_traceidratio';
  if (samplerName === 'always_on') return new AlwaysOnSampler();
  if (samplerName === 'always_off') return new AlwaysOffSampler();
  if (samplerName === 'parentbased_always_on') return new ParentBasedSampler({ root: new AlwaysOnSampler() });
  const ratioSampler = new TraceIdRatioBasedSampler(samplerArg);
  if (samplerName === 'traceidratio') return ratioSampler;
  return new ParentBasedSampler({ root: ratioSampler });
}

export async function forceFlushTracing(): Promise<void> {
  try {
    await current.processor?.forceFlush();
  } catch {
    // Best-effort flush.
  }
}

export async function shutdownTracing(): Promise<void> {
  const sdk = current.sdk;
  current = {};
  tracingEnabled = false;
  started = false;
  if (!sdk) return;
  try {
    await Promise.race([
      sdk.shutdown(),
      new Promise<void>((resolve) => {
        setTimeout(resolve, envInt('OTEL_BSP_EXPORT_TIMEOUT', DEFAULT_BSP_EXPORT_TIMEOUT_MS));
      }),
    ]);
  } catch {
    // Tracing shutdown is best-effort.
  }
}

export function resetTracingForTests(): void {
  started = false;
  tracingEnabled = false;
  current = {};
}
