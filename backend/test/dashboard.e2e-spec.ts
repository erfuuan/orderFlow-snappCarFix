import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { authedRequest, signupAccessToken } from './e2e-auth.js';
import { loadAppModule } from './load-app-module.js';

describe('Dashboard overview (e2e)', () => {
  const originalArgv = process.argv;
  let app: NestExpressApplication;
  let accessToken = '';

  beforeAll(async () => {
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
  });

  const http = () => authedRequest(app, accessToken);

  it('returns the default 7d overview from PostgreSQL', async () => {
    const response = await http().get('/api/v1/dashboard/overview').expect(200);
    expect(response.body.period.timezone).toBe('Asia/Tehran');
    expect(typeof response.body.summary.totalRevenue.value).toBe('string');
    expect(response.body.orderTrend.length).toBe(7);
    expect(response.body.itemTypeDistribution.items).toHaveLength(3);
    expect(response.body.fulfillmentStats).toHaveLength(3);
    expect(Array.isArray(response.body.recentOrders)).toBe(true);
    expect(response.body.generatedAt).toMatch(/Z$/);
  });

  it('rejects invalid date ranges', async () => {
    await http().get('/api/v1/dashboard/overview').query({ from: '2026-12-24' }).expect(400);
    await http().get('/api/v1/dashboard/overview').query({ from: '2026-12-31', to: '2026-12-24' }).expect(400);
    await http()
      .get('/api/v1/dashboard/overview')
      .query({ period: '7d', from: '2026-12-24', to: '2026-12-31' })
      .expect(400);
    await http().get('/api/v1/dashboard/overview').query({ period: '14d' }).expect(400);
  });

  it('serves a repeated request from cache without changing generatedAt immediately', async () => {
    const first = await http().get('/api/v1/dashboard/overview').query({ period: '30d' }).expect(200);
    const second = await http().get('/api/v1/dashboard/overview').query({ period: '30d' }).expect(200);
    expect(second.body.generatedAt).toBe(first.body.generatedAt);
    expect(second.body.summary.totalOrders.value).toBe(first.body.summary.totalOrders.value);
  });
});
