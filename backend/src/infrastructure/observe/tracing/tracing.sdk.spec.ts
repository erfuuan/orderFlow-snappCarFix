import { InMemorySpanExporter } from '@opentelemetry/sdk-trace';
import { currentTraceIds } from './trace-context.js';
import {
  forceFlushTracing,
  isTracingEnabled,
  resetTracingForTests,
  resolveTraceServiceName,
  shutdownTracing,
  startTracing,
} from './tracing.sdk.js';
import { withSpan } from './tracing.service.js';

describe('tracing SDK lifecycle', () => {
  const originalArgv = process.argv;
  const originalTracing = process.env.TRACING_ENABLED;

  afterEach(async () => {
    await shutdownTracing();
    resetTracingForTests();
    process.argv = originalArgv;
    if (originalTracing === undefined) delete process.env.TRACING_ENABLED;
    else process.env.TRACING_ENABLED = originalTracing;
  });

  it('does not start the SDK when tracing is disabled', async () => {
    process.env.TRACING_ENABLED = 'false';
    startTracing({ enabled: false });
    expect(isTracingEnabled()).toBe(false);
    await withSpan('order.create', async () => undefined);
    expect(currentTraceIds()).toBeUndefined();
  });

  it('starts once and exports spans through the configured exporter', async () => {
    const exporter = new InMemorySpanExporter();
    process.env.TRACING_ENABLED = 'true';
    process.argv = ['node', 'main.js', '--backend'];
    startTracing({ enabled: true, exporter, serviceName: 'orderflow-api' });
    startTracing({ enabled: true, exporter, serviceName: 'orderflow-api' });
    expect(isTracingEnabled()).toBe(true);
    expect(resolveTraceServiceName()).toBe('orderflow-api');

    await withSpan('order.create', async () => {
      expect(currentTraceIds()?.trace_id).toMatch(/^[0-9a-f]{32}$/);
    });
    await forceFlushTracing();
    const names = exporter.getFinishedSpans().map((span) => span.name);
    expect(names).toContain('order.create');
  });

  it('resolves worker and all-mode service names', () => {
    process.argv = ['node', 'main.js', '--all'];
    expect(resolveTraceServiceName()).toBe('orderflow-all');
    process.argv = ['node', 'main.js', '--worker-payment'];
    expect(resolveTraceServiceName()).toBe('orderflow-worker-payment');
    process.argv = ['node', 'main.js', '--worker-outbox'];
    expect(resolveTraceServiceName()).toBe('orderflow-worker-outbox');
  });

  it('continues business work when the Collector endpoint is unavailable', async () => {
    process.env.TRACING_ENABLED = 'true';
    process.env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT = 'http://127.0.0.1:1/v1/traces';
    startTracing({ enabled: true, serviceName: 'orderflow-api' });
    await expect(withSpan('order.create', async () => 'created')).resolves.toBe('created');
    await expect(forceFlushTracing()).resolves.toBeUndefined();
  });
});
