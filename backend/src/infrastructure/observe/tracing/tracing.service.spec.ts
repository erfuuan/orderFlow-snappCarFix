import { SpanStatusCode } from '@opentelemetry/api';
import { InMemorySpanExporter } from '@opentelemetry/sdk-trace';
import { InsufficientInventoryError } from '../../../modules/inventories/inventories.service.js';
import { forceFlushTracing, resetTracingForTests, shutdownTracing, startTracing } from './tracing.sdk.js';
import { recordBusinessOutcome, withSpan } from './tracing.service.js';

describe('tracing service', () => {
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

  it('ends spans on success and failure', async () => {
    await expect(withSpan('order.create', async () => 'ok')).resolves.toBe('ok');
    await expect(
      withSpan('order.create', async () => {
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    await forceFlushTracing();

    const spans = exporter.getFinishedSpans();
    expect(spans.map((span) => span.name)).toEqual(['order.create', 'order.create']);
    expect(spans[0]?.ended).toBe(true);
    expect(spans[1]?.status.code).toBe(SpanStatusCode.ERROR);
    expect(spans[1]?.ended).toBe(true);
  });

  it('does not treat insufficient inventory as an infrastructure exception', async () => {
    await expect(
      withSpan('fulfillment.physical.process', async () => {
        throw new InsufficientInventoryError();
      }),
    ).rejects.toBeInstanceOf(InsufficientInventoryError);
    await forceFlushTracing();

    const span = exporter.getFinishedSpans()[0];
    expect(span?.status.code).not.toBe(SpanStatusCode.ERROR);
    expect(span?.events.some((event) => event.name === 'exception')).toBe(false);
  });

  it('records a business outcome without marking the span as an error', async () => {
    await withSpan('payment.finalize', async () => {
      recordBusinessOutcome('failed', { 'payment.outcome': 'failed' });
    });
    await forceFlushTracing();
    const span = exporter.getFinishedSpans()[0];
    expect(span?.attributes['payment.outcome']).toBe('failed');
    expect(span?.status.code).toBe(SpanStatusCode.OK);
  });
});
