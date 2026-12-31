import { randomUUID } from 'node:crypto';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { authedRequest, signupAccessToken } from './e2e-auth.js';
import { loadAppModule, withoutSharedDigitalConsumer } from './load-app-module.js';

describe('Payment processing API (e2e)', () => {
  const originalArgv = process.argv;
  let app: NestExpressApplication;
  let prisma: import('../src/database/prisma.service.js').PrismaService;
  let accessToken = '';

  beforeAll(async () => {
    const { AppModule } = await loadAppModule('--all');
    const { configureHttpApp } = await import('../src/common/http-app.js');
    const { PrismaService } = await import('../src/database/prisma.service.js');
    const moduleRef = await (
      await withoutSharedDigitalConsumer(Test.createTestingModule({ imports: [AppModule.forRoot()] }))
    ).compile();
    app = moduleRef.createNestApplication<NestExpressApplication>({ logger: false });
    configureHttpApp(app);
    await app.init();
    prisma = app.get(PrismaService);
    accessToken = await signupAccessToken(app);
  }, 30_000);

  afterAll(async () => {
    await app?.close();
    process.argv = originalArgv;
  });

  const http = () => authedRequest(app, accessToken);

  it('lists persisted payments and processes a newly created mixed order', async () => {
    const customer = await http()
      .post('/api/v1/customers')
      .send({ firstName: 'خریدار', lastName: 'پرداخت' })
      .expect(201);
    const digital = await http()
      .post('/api/v1/products')
      .send({ name: `دیجیتال ${randomUUID()}`, type: 'DIGITAL', price: '100000' })
      .expect(201);
    const subscription = await http()
      .post('/api/v1/products')
      .send({ name: `اشتراک ${randomUUID()}`, type: 'SUBSCRIPTION', price: '200000', subscriptionDurationDays: 30 })
      .expect(201);
    const physical = await http()
      .post('/api/v1/products')
      .send({ name: `فیزیکی ${randomUUID()}`, type: 'PHYSICAL', price: '300000', initialInventoryQuantity: 4 })
      .expect(201);

    const created = await http()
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

    const deadline = Date.now() + 20_000;
    let detail = await http().get(`/api/v1/orders/${created.body.id}`).expect(200);
    while (Date.now() < deadline && !['PAID', 'FAILED'].includes(detail.body.status) && detail.body.payment?.status !== 'TIMEOUT') {
      await new Promise((resolve) => setTimeout(resolve, 250));
      detail = await http().get(`/api/v1/orders/${created.body.id}`).expect(200);
    }

    expect(['PAID', 'FAILED', 'PAYMENT_PROCESSING']).toContain(detail.body.status);
    expect(detail.body.payment.reference).toBe(`pay_${created.body.id}`);
    if (detail.body.status === 'PAID') {
      expect(detail.body.payment.status).toBe('SUCCEEDED');
      expect(detail.body.payment.paidAt).toBeTruthy();
      expect(detail.body.items.every((item: { status: string }) => item.status === 'PENDING')).toBe(true);
      expect(detail.body.events.some((event: { eventType: string }) => event.eventType === 'PAYMENT_SUCCEEDED')).toBe(true);
      const itemIds = detail.body.items.map((item: { id: string }) => item.id);
      expect(await prisma.outboxEvent.count({ where: { aggregateId: { in: itemIds } } })).toBe(3);
    }
    if (detail.body.status === 'FAILED') {
      expect(detail.body.payment.status).toBe('FAILED');
      expect(detail.body.items.every((item: { status: string }) => item.status === 'CANCELLED')).toBe(true);
    }

    const listed = await http().get('/api/v1/payments?limit=5').expect(200);
    expect(listed.body.data.length).toBeGreaterThan(0);
    expect(listed.body.data[0].amount).toMatch(/^[0-9]+$/);
  }, 30_000);
});
