import type { NestExpressApplication } from '@nestjs/platform-express';
import { SchedulerRegistry } from '@nestjs/schedule';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { loadAppModule, withoutSharedDigitalConsumer } from './load-app-module.js';

// Requires the infrastructure started by `npm run infra:up`.
describe('OrderFlow (e2e)', () => {
  const originalArgv = process.argv;
  let app: NestExpressApplication;

  beforeAll(async () => {
    const { AppModule } = await loadAppModule('--all');
    const { configureHttpApp } = await import('../src/common/http-app.js');
    const moduleRef = await (
      await withoutSharedDigitalConsumer(Test.createTestingModule({ imports: [AppModule.forRoot()] }))
    ).compile();
    app = moduleRef.createNestApplication<NestExpressApplication>({ logger: false });
    configureHttpApp(app);
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
    process.argv = originalArgv;
  });

  const get = (path: string) => request(app.getHttpServer()).get(path);

  it('serves the versioned root with security headers', async () => {
    const res = await get('/api/v1').expect(200);
    expect(res.body).toMatchObject({ name: 'orderflow', version: 'v1' });
    expect(res.headers['x-content-type-options']).toBe('nosniff');
  });

  it('reports liveness', async () => {
    await get('/api/v1/health/live').expect(200, { status: 'ok' });
  });

  it('reports readiness of every dependency', async () => {
    const expected = { status: 'ok', checks: { postgres: 'up', redis: 'up', rabbitmq: 'up' } };
    await get('/api/v1/health/ready').expect(200, expected);
    const res = await get('/api/v1/health').expect(200);
    expect(res.body).toMatchObject(expected);
  });

  it('serves Swagger and Scalar', async () => {
    await get('/api/v1/docs-swagger').expect(200);
    const res = await get('/api/v1/docs-swagger-json').expect(200);
    expect(Object.keys(res.body.paths)).toContain('/api/v1/health/ready');
    await get('/api/v1/docs-scalar').expect(200);
  });

  it('limits JSON bodies to 5 MB', async () => {
    const post = (bytes: number) =>
      request(app.getHttpServer()).post('/api/v1/health').send({ data: 'x'.repeat(bytes) });
    await post(1024 * 1024).expect(404);
    await post(6 * 1024 * 1024).expect(413);
  });

  it('registers the scheduler only when workers are enabled', async () => {
    expect(app.get(SchedulerRegistry)).toBeDefined();

    const { AppModule } = await loadAppModule('--backend');
    const backendOnly = await Test.createTestingModule({ imports: [AppModule.forRoot()] }).compile();
    expect(() => backendOnly.get(SchedulerRegistry)).toThrow();
    await backendOnly.close();
  });
});
