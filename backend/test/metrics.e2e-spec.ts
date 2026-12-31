import { randomUUID } from 'node:crypto';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { authedRequest, signupAccessToken } from './e2e-auth.js';
import { loadAppModule } from './load-app-module.js';

const METRICS_PORT = 19100;

async function scrape(): Promise<string> {
  const response = await fetch(`http://127.0.0.1:${METRICS_PORT}/metrics`);
  expect(response.status).toBe(200);
  expect(response.headers.get('content-type')).toContain('text/plain');
  return response.text();
}

describe('Application metrics (e2e)', () => {
  const originalArgv = process.argv;
  const originalMetrics = {
    enabled: process.env.METRICS_ENABLED,
    host: process.env.METRICS_HOST,
    port: process.env.METRICS_PORT,
  };
  let app: NestExpressApplication;
  let accessToken = '';

  beforeAll(async () => {
    process.env.METRICS_ENABLED = 'true';
    process.env.METRICS_HOST = '127.0.0.1';
    process.env.METRICS_PORT = String(METRICS_PORT);
    const { AppModule } = await loadAppModule('--backend');
    const { configureHttpApp } = await import('../src/common/http-app.js');
    const moduleRef = await Test.createTestingModule({ imports: [AppModule.forRoot()] }).compile();
    app = moduleRef.createNestApplication<NestExpressApplication>({ logger: false });
    configureHttpApp(app);
    await app.init();
    accessToken = await signupAccessToken(app);
  });

  afterAll(async () => {
    await app?.close();
    process.argv = originalArgv;
    process.env.METRICS_ENABLED = originalMetrics.enabled ?? 'false';
    process.env.METRICS_HOST = originalMetrics.host;
    process.env.METRICS_PORT = originalMetrics.port;
  });

  it('exposes runtime, HTTP and pool metrics on the dedicated listener', async () => {
    await request(app.getHttpServer()).get('/api/v1/health/live').expect(200);
    const body = await scrape();
    expect(body).toContain('orderflow_http_requests_total');
    expect(body).toContain('orderflow_http_request_duration_seconds_bucket');
    expect(body).toContain('process_resident_memory_bytes');
    expect(body).toContain('orderflow_postgres_pool_connections');
    expect(body).toContain('route="/api/v1/health/live"');
    expect(body).toMatch(/orderflow_http_requests_in_flight\{[^}]+\} 0/);
  });

  it('records authentication and validation failures', async () => {
    await request(app.getHttpServer()).get('/api/v1/auth/me').expect(401);
    await authedRequest(app, accessToken).post('/api/v1/orders').send({}).expect(400);
    const body = await scrape();
    expect(body).toContain('status_code="401"');
    expect(body).toContain('status_code="400"');
  });

  it('normalizes route labels and records idempotent order creation', async () => {
    const http = authedRequest(app, accessToken);
    const customer = await http.post('/api/v1/customers').send({ firstName: 'متریک', lastName: 'سفارش' }).expect(201);
    const product = await http
      .post('/api/v1/products')
      .send({ name: `metrics-${randomUUID()}`, type: 'DIGITAL', price: '1000' })
      .expect(201);
    const payload = { customerId: customer.body.id, items: [{ productId: product.body.id, quantity: 1 }] };
    const key = randomUUID();
    const created = await http.post('/api/v1/orders').set('Idempotency-Key', key).send(payload).expect(201);
    await http.post('/api/v1/orders').set('Idempotency-Key', key).send(payload).expect(200);
    await http.get(`/api/v1/orders/${created.body.id}`).expect(200);

    const body = await scrape();
    expect(body).toContain('orderflow_orders_created_total');
    expect(body).toContain('outcome="created"');
    expect(body).toContain('outcome="replay"');
    expect(body).toContain('route="/api/v1/orders/:id"');
    expect(body).not.toContain(created.body.id);
    expect(body).not.toContain(customer.body.id);
  });

  it('records dashboard cache lookups', async () => {
    const query = { from: '2026-02-01', to: '2026-02-02' };
    await authedRequest(app, accessToken).get('/api/v1/dashboard/overview').query(query).expect(200);
    await authedRequest(app, accessToken).get('/api/v1/dashboard/overview').query(query).expect(200);
    const body = await scrape();
    expect(body).toContain('orderflow_cache_requests_total{result="miss"}');
    expect(body).toContain('orderflow_cache_requests_total{result="hit"}');
  });

  it('does not expose business routes on the metrics listener', async () => {
    const response = await fetch(`http://127.0.0.1:${METRICS_PORT}/api/v1/health/live`);
    expect(response.status).toBe(404);
  });
});
