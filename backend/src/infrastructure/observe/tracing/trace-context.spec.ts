import { context, propagation, ROOT_CONTEXT, trace } from '@opentelemetry/api';
import { InMemorySpanExporter } from '@opentelemetry/sdk-trace';
import {
  attachTraceContextToPayload,
  captureCurrentTraceContext,
  contextFromDurableTrace,
  currentTraceIds,
  extractContextFromHeaders,
  injectTraceContextIntoHeaders,
  isValidTraceparent,
  parseDurableTraceContext,
  readTraceContextFromPayload,
  stripTraceContextFromPayload,
} from './trace-context.js';
import { TRACE_CONTEXT_PAYLOAD_KEY } from './tracing.constants.js';
import { forceFlushTracing, resetTracingForTests, shutdownTracing, startTracing } from './tracing.sdk.js';

const VALID_PARENT = '00-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-bbbbbbbbbbbbbbbb-01';

describe('trace context', () => {
  const exporter = new InMemorySpanExporter();

  beforeAll(() => {
    process.env.TRACING_ENABLED = 'true';
    startTracing({ enabled: true, exporter, serviceName: 'orderflow-test' });
  });

  afterAll(async () => {
    await shutdownTracing();
    resetTracingForTests();
  });

  beforeEach(() => {
    exporter.reset();
  });

  it('accepts a valid W3C traceparent and rejects invalid values', () => {
    expect(isValidTraceparent(VALID_PARENT)).toBe(true);
    expect(isValidTraceparent('00-00000000000000000000000000000000-bbbbbbbbbbbbbbbb-01')).toBe(false);
    expect(isValidTraceparent('not-a-traceparent')).toBe(false);
    expect(parseDurableTraceContext({ traceparent: 'bad' })).toBeUndefined();
    expect(parseDurableTraceContext({ traceparent: VALID_PARENT, baggage: 'secret=1' })).toEqual({
      traceparent: VALID_PARENT,
    });
  });

  it('injects and extracts RabbitMQ headers without baggage', async () => {
    const tracer = trace.getTracer('test');
    await tracer.startActiveSpan('producer', async (span) => {
      const headers = injectTraceContextIntoHeaders({ existing: 'keep', baggage: 'nope' });
      expect(headers.existing).toBe('keep');
      expect(headers.baggage).toBeUndefined();
      expect(isValidTraceparent(headers.traceparent)).toBe(true);
      const extracted = extractContextFromHeaders(headers);
      expect(trace.getSpanContext(extracted)?.traceId).toBe(span.spanContext().traceId);
      span.end();
    });
  });

  it('ignores missing and invalid headers', () => {
    expect(extractContextFromHeaders(undefined)).toBe(ROOT_CONTEXT);
    expect(trace.getSpanContext(extractContextFromHeaders({ traceparent: 'nope' }))).toBeUndefined();
  });

  it('persists and strips durable outbox context without changing business fields', async () => {
    const tracer = trace.getTracer('test');
    await tracer.startActiveSpan('order.create', async (span) => {
      const payload = attachTraceContextToPayload({ orderId: 'order-1', paymentId: 'pay-1' });
      expect(payload).toMatchObject({ orderId: 'order-1' });
      expect(readTraceContextFromPayload(payload)?.traceparent).toContain(span.spanContext().traceId);
      const stripped = stripTraceContextFromPayload(payload);
      expect(stripped).toEqual({ orderId: 'order-1', paymentId: 'pay-1' });
      expect(contextFromDurableTrace(readTraceContextFromPayload(payload))).toBeDefined();
      expect(TRACE_CONTEXT_PAYLOAD_KEY).toBe('traceContext');
      span.end();
    });
  });

  it('does not invent trace IDs when no active span exists', () => {
    expect(currentTraceIds()).toBeUndefined();
    expect(captureCurrentTraceContext()).toBeUndefined();
    expect(attachTraceContextToPayload({ orderId: 'order-1' })).toEqual({ orderId: 'order-1' });
    expect(readTraceContextFromPayload({ orderId: 'order-1' })).toBeUndefined();
  });

  it('keeps concurrent spans isolated', async () => {
    const tracer = trace.getTracer('test');
    const ids = await Promise.all([
      tracer.startActiveSpan('a', async (span) => {
        await Promise.resolve();
        const current = currentTraceIds();
        span.end();
        return current;
      }),
      tracer.startActiveSpan('b', async (span) => {
        await Promise.resolve();
        const current = currentTraceIds();
        span.end();
        return current;
      }),
    ]);
    expect(ids[0]?.trace_id).toBeTruthy();
    expect(ids[1]?.trace_id).toBeTruthy();
    expect(ids[0]?.span_id).not.toBe(ids[1]?.span_id);
    expect(context.active()).toBe(ROOT_CONTEXT);
    expect(propagation.fields()).toBeDefined();
    await forceFlushTracing();
  });
});
