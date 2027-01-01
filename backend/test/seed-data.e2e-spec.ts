import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { uniquePhone } from './e2e-auth.js';
import { loadAppModule } from './load-app-module.js';

describe('Seed data API (e2e)', () => {
  const originalArgv = process.argv;
  const originalSuccess = process.env.PAYMENT_SIMULATION_SUCCESS_RATE;
  const originalFailure = process.env.PAYMENT_SIMULATION_FAILURE_RATE;
  const originalTimeout = process.env.PAYMENT_SIMULATION_TIMEOUT_RATE;
  let app: NestExpressApplication;
  let prisma: import('../src/database/prisma.service.js').PrismaService;
  let redis: import('../src/infrastructure/redis/redis.service.js').RedisService;

  beforeAll(async () => {
    process.env.PAYMENT_SIMULATION_SUCCESS_RATE = '100';
    process.env.PAYMENT_SIMULATION_FAILURE_RATE = '0';
    process.env.PAYMENT_SIMULATION_TIMEOUT_RATE = '0';
    const { AppModule } = await loadAppModule('--all');
    const { configureHttpApp } = await import('../src/common/http-app.js');
    const { PrismaService } = await import('../src/database/prisma.service.js');
    const { RedisService } = await import('../src/infrastructure/redis/redis.service.js');
    const moduleRef = await Test.createTestingModule({ imports: [AppModule.forRoot()] }).compile();
    app = moduleRef.createNestApplication<NestExpressApplication>({ logger: false });
    configureHttpApp(app);
    await app.init();
    prisma = app.get(PrismaService);
    redis = app.get(RedisService);
  }, 30_000);

  afterAll(async () => {
    await app?.close();
    process.argv = originalArgv;
    restoreEnv('PAYMENT_SIMULATION_SUCCESS_RATE', originalSuccess);
    restoreEnv('PAYMENT_SIMULATION_FAILURE_RATE', originalFailure);
    restoreEnv('PAYMENT_SIMULATION_TIMEOUT_RATE', originalTimeout);
  });

  beforeEach(async () => {
    const keys = await redis.client.keys('ratelimit:seed-data:*');
    if (keys.length > 0) await redis.client.del(...keys);
  });

  const http = () => request(app.getHttpServer());

  it('is public, bounded, additive, and fills all 14 tables through business workflows', async () => {
    await http().get('/api/v1/customers').expect(401);
    await http().post('/api/v1/seed-data').send({ customers: 101 }).expect(400);

    const existing = await prisma.customer.create({
      data: { firstName: 'موجود', lastName: 'پایدار', phone: uniquePhone() },
    });
    const beforeCustomers = await prisma.customer.count();

    const started = await http().post('/api/v1/seed-data').send({ customers: 3, products: 3, orders: 4 }).expect(202);
    expect(started.body.status).toBe('started');
    const created = await waitForSeedResult(http);
    expect(created.requested).toEqual({ customers: 3, products: 3, orders: 4 });
    expect(created.created.customers).toBe(3);
    expect(created.created.products).toBe(3);
    expect(created.created.orders).toBe(4);
    expect(created.totals.customers).toBe(beforeCustomers + 3);

    const preserved = await prisma.customer.findUnique({ where: { id: existing.id } });
    expect(preserved?.firstName).toBe('موجود');

    const counts = {
      customers: await prisma.customer.count(),
      products: await prisma.product.count(),
      orders: await prisma.order.count(),
      payments: await prisma.payment.count(),
      orderItems: await prisma.orderItem.count(),
      shipments: await prisma.shipment.count(),
      orderEvents: await prisma.orderEvent.count(),
      processedMessages: await prisma.processedMessage.count(),
      inventories: await prisma.inventory.count(),
      inventoryReservations: await prisma.inventoryReservation.count(),
      digitalEntitlements: await prisma.digitalEntitlement.count(),
      subscriptions: await prisma.subscription.count(),
      subscriptionActivations: await prisma.subscriptionActivation.count(),
      outboxEvents: await prisma.outboxEvent.count(),
    };
    for (const [table, count] of Object.entries(counts)) {
      expect(count, table).toBeGreaterThan(0);
    }

    const secondStarted = await http().post('/api/v1/seed-data').send({ customers: 1, products: 3, orders: 1 }).expect(202);
    expect(secondStarted.body.status).toBe('started');
    const second = await waitForSeedResult(http);
    expect(second.totals.customers).toBeGreaterThan(created.totals.customers);
    expect(await prisma.customer.findUnique({ where: { id: existing.id } })).not.toBeNull();
  }, 60_000);

  it('rejects a second request while generation is running', async () => {
    const first = Promise.resolve(http().post('/api/v1/seed-data').send({ customers: 2, products: 3, orders: 2 }));
    await new Promise((resolve) => setTimeout(resolve, 50));
    const second = await http().post('/api/v1/seed-data').send({ customers: 1, products: 3, orders: 1 });
    const firstResult = await first;
    expect([firstResult.status, second.status]).toEqual(expect.arrayContaining([202, 409]));
    expect(firstResult.status).not.toBe(second.status);
  }, 60_000);
});

async function waitForSeedResult(http: () => ReturnType<typeof request>): Promise<{
  requested: { customers: number; products: number; orders: number };
  created: { customers: number; products: number; orders: number };
  totals: { customers: number };
}> {
  for (let attempt = 0; attempt < 240; attempt += 1) {
    const response = await http().get('/api/v1/seed-data/status').expect(200);
    if (!response.body.running && response.body.lastResult) return response.body.lastResult;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error('Seed data generation did not complete within the test timeout');
}

function restoreEnv(name: string, value: string | undefined): void {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}
