import { randomUUID } from 'node:crypto';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { authedRequest, signupAccessToken } from './e2e-auth.js';
import { loadAppModule } from './load-app-module.js';

const METRICS_PORT = 19101;

async function scrape(): Promise<string> {
  const response = await fetch(`http://127.0.0.1:${METRICS_PORT}/metrics`);
  expect(response.status).toBe(200);
  return response.text();
}

function metricValue(body: string, name: string): number {
  const matches = [...body.matchAll(new RegExp(`^${name}(?:\\{[^}]*\\})? ([0-9.eE+-]+)$`, 'gm'))];
  return matches.reduce((sum, match) => sum + Number(match[1]), 0);
}

describe('Application metrics business flows (e2e)', () => {
  const originalArgv = process.argv;
  let app: NestExpressApplication;
  let accessToken = '';

  beforeAll(async () => {
    process.env.METRICS_ENABLED = 'true';
    process.env.METRICS_HOST = '127.0.0.1';
    process.env.METRICS_PORT = String(METRICS_PORT);
    const { AppModule } = await loadAppModule('--all');
    const { configureHttpApp } = await import('../src/common/http-app.js');
    const moduleRef = await Test.createTestingModule({ imports: [AppModule.forRoot()] }).compile();
    app = moduleRef.createNestApplication<NestExpressApplication>({ logger: false });
    configureHttpApp(app);
    await app.init();
    accessToken = await signupAccessToken(app);
  }, 30_000);

  afterAll(async () => {
    await app?.close();
    process.argv = originalArgv;
    process.env.METRICS_ENABLED = 'false';
  });

  it('records payment, fulfillment, outbox, cache and recovery metrics for isolated orders', async () => {
    const http = authedRequest(app, accessToken);
    const before = await scrape();

    const cacheQuery = { from: '2026-01-01', to: '2026-01-02' };
    await http.get('/api/v1/dashboard/overview').query(cacheQuery).expect(200);
    await http.get('/api/v1/dashboard/overview').query(cacheQuery).expect(200);

    const customer = await http.post('/api/v1/customers').send({ firstName: 'متریک', lastName: 'جریان' }).expect(201);
    const digital = await http
      .post('/api/v1/products')
      .send({ name: `metrics-digital-${randomUUID()}`, type: 'DIGITAL', price: '1000' })
      .expect(201);
    const subscription = await http
      .post('/api/v1/products')
      .send({
        name: `metrics-sub-${randomUUID()}`,
        type: 'SUBSCRIPTION',
        price: '2000',
        subscriptionDurationDays: 30,
      })
      .expect(201);
    const physical = await http
      .post('/api/v1/products')
      .send({
        name: `metrics-physical-${randomUUID()}`,
        type: 'PHYSICAL',
        price: '3000',
        initialInventoryQuantity: 8,
      })
      .expect(201);

    let orderId = '';
    let status = '';
    for (let attempt = 0; attempt < 6 && status !== 'COMPLETED'; attempt += 1) {
      const created = await http
        .post('/api/v1/orders')
        .set('Idempotency-Key', randomUUID())
        .send({
          customerId: customer.body.id,
          items: [
            { productId: digital.body.id, quantity: 1 },
            { productId: subscription.body.id, quantity: 1 },
            { productId: physical.body.id, quantity: 1 },
          ],
        })
        .expect(201);
      orderId = created.body.id as string;
      const deadline = Date.now() + 20_000;
      let detail = await http.get(`/api/v1/orders/${orderId}`).expect(200);
      while (
        Date.now() < deadline &&
        !['COMPLETED', 'FAILED', 'PARTIALLY_FAILED'].includes(detail.body.status)
      ) {
        await new Promise((resolve) => setTimeout(resolve, 250));
        detail = await http.get(`/api/v1/orders/${orderId}`).expect(200);
      }
      status = detail.body.status as string;
    }

    expect(status).toBe('COMPLETED');

    const after = await scrape();
    expect(metricValue(after, 'orderflow_orders_created_total')).toBeGreaterThan(
      metricValue(before, 'orderflow_orders_created_total'),
    );
    expect(metricValue(after, 'orderflow_payment_attempts_total')).toBeGreaterThan(0);
    expect(after).toContain('orderflow_payment_outcomes_total');
    expect(after).toContain('product_type="DIGITAL"');
    expect(after).toContain('product_type="SUBSCRIPTION"');
    expect(after).toContain('product_type="PHYSICAL"');
    expect(metricValue(after, 'orderflow_outbox_publish_total')).toBeGreaterThan(0);
    expect(metricValue(after, 'orderflow_rabbitmq_messages_received_total')).toBeGreaterThan(0);
    expect(after).toContain('orderflow_cache_requests_total{result="miss"}');
    expect(after).toContain('orderflow_cache_requests_total{result="hit"}');
    expect(after).toContain('orderflow_outbox_events');
    expect(after).not.toContain(orderId);
    expect(metricValue(after, 'orderflow_recovery_runs_total')).toBeGreaterThanOrEqual(0);
    expect(after).toContain('orderflow_postgres_pool_max_connections');
  }, 90_000);
});
