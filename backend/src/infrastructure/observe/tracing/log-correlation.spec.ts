import { context, trace } from '@opentelemetry/api';
import { InMemorySpanExporter } from '@opentelemetry/sdk-trace';
import { currentTraceIds, extractContextFromHeaders, injectTraceContextIntoHeaders } from './trace-context.js';
import { forceFlushTracing, resetTracingForTests, shutdownTracing, startTracing } from './tracing.sdk.js';
import { withContext, withSpan } from './tracing.service.js';

describe('Pino log correlation', () => {
  const exporter = new InMemorySpanExporter();

  beforeAll(() => {
    process.env.TRACING_ENABLED = 'true';
    startTracing({ enabled: true, exporter, serviceName: 'orderflow-test' });
  });

  afterAll(async () => {
    await shutdownTracing();
    resetTracingForTests();
  });

  it('returns no IDs without an active span', () => {
    expect(currentTraceIds()).toBeUndefined();
  });

  it('exposes the active trace and span IDs for log mixins', async () => {
    await withSpan('order.create', async (span) => {
      expect(currentTraceIds()).toEqual({
        trace_id: span.spanContext().traceId,
        span_id: span.spanContext().spanId,
      });
    });
    expect(currentTraceIds()).toBeUndefined();
    await forceFlushTracing();
  });

  it('correlates logs inside extracted RabbitMQ consumer context', async () => {
    const headers = await withSpan('outbox.publish', async () => injectTraceContextIntoHeaders({}));
    const extracted = extractContextFromHeaders(headers);
    await withContext(extracted, async () => {
      await withSpan('rabbitmq.consume orderflow.payment.requested', async (span) => {
        const ids = currentTraceIds();
        expect(ids?.trace_id).toBe(span.spanContext().traceId);
        expect(ids?.span_id).toBe(span.spanContext().spanId);
      });
    });
    expect(trace.getSpan(context.active())).toBeUndefined();
    await forceFlushTracing();
    const consume = exporter.getFinishedSpans().find((span) => span.name.startsWith('rabbitmq.consume'));
    const publish = exporter.getFinishedSpans().find((span) => span.name === 'outbox.publish');
    expect(consume?.spanContext().traceId).toBe(publish?.spanContext().traceId);
  });
});
