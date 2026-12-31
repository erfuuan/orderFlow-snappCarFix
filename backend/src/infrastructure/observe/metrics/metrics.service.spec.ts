import type { ConfigService } from '@nestjs/config';
import { CUSTOM_METRIC_NAMES, MetricsService } from './metrics.service.js';

function config(enabled = true): ConfigService {
  return {
    get: (key: string) => (key === 'metrics.enabled' ? enabled : undefined),
  } as ConfigService;
}

describe('MetricsService', () => {
  it('registers custom metrics once on a dedicated registry', async () => {
    const metrics = new MetricsService(config());
    metrics.recordOrderCreated();
    metrics.recordHttp('GET', '/api/v1/health/live', '200', 0.01);
    const body = await metrics.metrics();

    for (const name of CUSTOM_METRIC_NAMES) {
      expect(metrics.registry.getSingleMetric(name)).toBeDefined();
    }
    expect(body).toContain('orderflow_orders_created_total 1');
    expect(body).toContain('orderflow_http_requests_total{method="GET",route="/api/v1/health/live",status_code="200"} 1');
    expect(body).toContain('process_cpu_user_seconds_total');
    expect(CUSTOM_METRIC_NAMES).toHaveLength(50);
  });

  it('does not record when metrics are disabled', async () => {
    const metrics = new MetricsService(config(false));
    metrics.recordOrderCreated();
    await expect(metrics.registry.getSingleMetric('orderflow_orders_created_total')?.get()).resolves.toMatchObject({
      values: [expect.objectContaining({ value: 0 })],
    });
  });

  it('keeps histogram observations and in-flight cleanup', async () => {
    const metrics = new MetricsService(config());
    metrics.incHttpInFlight('GET', '/api/v1/orders/:id');
    metrics.recordHttp('GET', '/api/v1/orders/:id', '200', 0.02);
    metrics.decHttpInFlight('GET', '/api/v1/orders/:id');
    const body = await metrics.metrics();
    expect(body).toContain('orderflow_http_request_duration_seconds_bucket');
    expect(body).toContain('orderflow_http_requests_in_flight{method="GET",route="/api/v1/orders/:id"} 0');
  });

  it('does not emit high-cardinality identifier labels', async () => {
    const metrics = new MetricsService(config());
    metrics.recordOrderCreated();
    metrics.recordFulfillmentOutcome('DIGITAL', 'success', 'none', 0.1);
    const body = await metrics.metrics();
    expect(body).not.toMatch(/orderId|customerId|paymentId|messageId|email|trackingCode/);
  });

  it('keeps the last snapshot when a refresh fails', async () => {
    const metrics = new MetricsService(config());
    metrics.setOutboxSnapshot({
      pending: 4,
      processing: 1,
      failed: 0,
      published: 9,
      oldestPendingAgeSeconds: 12,
    });
    metrics.markSnapshotFailure();
    const body = await metrics.metrics();
    expect(body).toContain('orderflow_outbox_events{status="PENDING"} 4');
    expect(body).toContain('orderflow_metrics_snapshot_success 0');
  });
});
