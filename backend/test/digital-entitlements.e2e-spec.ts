import { Test, type TestingModule } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { configureHttpApp } from '../src/common/http-app.js';
import { authedRequest, signupAccessToken } from './e2e-auth.js';
import { loadAppModule } from './load-app-module.js';

describe('Digital entitlements API (e2e)', () => {
  let app: NestExpressApplication;
  let accessToken = '';

  beforeAll(async () => {
    const { AppModule } = await loadAppModule('--backend');
    const moduleRef: TestingModule = await Test.createTestingModule({
      imports: [AppModule.forRoot()],
    }).compile();
    app = moduleRef.createNestApplication();
    configureHttpApp(app);
    await app.init();
    accessToken = await signupAccessToken(app);
  });

  afterAll(async () => {
    await app?.close();
  });

  const http = () => authedRequest(app, accessToken);

  it('lists digital entitlements with pagination', async () => {
    const response = await http().get('/api/v1/digital-entitlements').query({ page: 1, limit: 20 });
    expect(response.status).toBe(200);
    expect(response.body).toEqual(
      expect.objectContaining({
        data: expect.any(Array),
        meta: expect.objectContaining({ page: 1, limit: 20 }),
      }),
    );
  });

  it('returns 404 for a missing entitlement', async () => {
    const response = await http().get(`/api/v1/digital-entitlements/${randomUUID()}`);
    expect(response.status).toBe(404);
  });
});
import { randomUUID } from 'node:crypto';
