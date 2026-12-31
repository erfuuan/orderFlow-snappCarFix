import { randomUUID } from 'node:crypto';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { authedRequest, signupAccessToken } from './e2e-auth.js';
import { loadAppModule } from './load-app-module.js';

describe('Manual retry fulfillment (e2e)', () => {
  const originalArgv = process.argv;
  let app: NestExpressApplication;
  let prisma: import('../src/database/prisma.service.js').PrismaService;
  let accessToken = '';

  beforeAll(async () => {
    process.env.PAYMENT_SIMULATION_SUCCESS_RATE = '100';
    process.env.PAYMENT_SIMULATION_FAILURE_RATE = '0';
    process.env.PAYMENT_SIMULATION_TIMEOUT_RATE = '0';
    const { AppModule } = await loadAppModule('--all');
    const { configureHttpApp } = await import('../src/common/http-app.js');
    const { PrismaService } = await import('../src/database/prisma.service.js');
    const moduleRef = await Test.createTestingModule({ imports: [AppModule.forRoot()] }).compile();
    app = moduleRef.createNestApplication<NestExpressApplication>({ logger: false });
    configureHttpApp(app);
    await app.init();
    prisma = app.get(PrismaService);
    accessToken = await signupAccessToken(app);
  }, 40_000);

  afterAll(async () => {
    await app?.close();
    process.argv = originalArgv;
  });

  const http = () => authedRequest(app, accessToken);

  async function waitFor<T>(read: () => Promise<T>, predicate: (value: T) => boolean, timeout = 20_000) {
    return vi.waitFor(async () => {
      const value = await read();
      expect(predicate(value)).toBe(true);
      return value;
    }, { timeout, interval: 200 });
  }

  it('retries a physical item after restock without repeating payment or duplicating shipment', { timeout: 40_000 }, async () => {
    const customer = await http().post('/api/v1/customers').send({ firstName: 'فیزیکی', lastName: 'تلاش' }).expect(201);
    const product = await http()
      .post('/api/v1/products')
      .send({ name: `فیزیکی ${randomUUID()}`, type: 'PHYSICAL', price: '100000', initialInventoryQuantity: 1 })
      .expect(201);
    const created = await http()
      .post('/api/v1/orders')
      .set('Idempotency-Key', randomUUID())
      .send({ customerId: customer.body.id, items: [{ productId: product.body.id, quantity: 2 }] })
      .expect(201);

    const failed = await waitFor(
      () => prisma.order.findUniqueOrThrow({ where: { id: created.body.id }, include: { orderItems: true, payment: true } }),
      (order) => order.orderItems[0]?.status === 'FAILED',
    );
    const item = failed.orderItems[0];
    if (!item || !failed.payment) throw new Error('Failed physical order was not persisted');
    expect(item.failureReason).toBe('INSUFFICIENT_INVENTORY');
    const paymentAttempts = failed.payment.attempts;
    const inventory = await prisma.inventory.findUniqueOrThrow({ where: { productId: product.body.id } });
    await http().post(`/api/v1/inventories/${inventory.id}/restock`).send({ quantity: 2 }).expect(201);

    const retry = await http().post(`/api/v1/orders/${created.body.id}/retry`).expect(202);
    expect(retry.body.scheduledItemIds).toEqual([item.id]);

    const completed = await waitFor(
      () =>
        prisma.order.findUniqueOrThrow({
          where: { id: created.body.id },
          include: { orderItems: { include: { inventoryReservation: true, shipment: true } }, payment: true },
        }),
      (order) => order.status === 'COMPLETED',
    );
    expect(completed.payment?.status).toBe('SUCCEEDED');
    expect(completed.payment?.attempts).toBe(paymentAttempts);
    expect(completed.orderItems[0]?.inventoryReservation?.status).toBe('CONFIRMED');
    expect(completed.orderItems[0]?.shipment).toBeTruthy();
    expect(await prisma.inventoryReservation.count({ where: { orderItemId: item.id } })).toBe(1);
    expect(await prisma.shipment.count({ where: { orderItemId: item.id } })).toBe(1);
    expect(completed.orderItems[0]?.attempts).toBeGreaterThan(item.attempts);
  });

  it('retries failed digital and subscription items without duplicate effects', { timeout: 40_000 }, async () => {
    for (const productType of ['DIGITAL', 'SUBSCRIPTION'] as const) {
      const customer = await prisma.customer.create({ data: { firstName: 'دیجیتال', lastName: 'تلاش' } });
      const product = await prisma.product.create({
        data: {
          name: `${productType} ${randomUUID()}`,
          type: productType,
          price: 100000n,
          subscriptionDurationDays: productType === 'SUBSCRIPTION' ? 30 : null,
        },
      });
      const order = await prisma.order.create({
        data: {
          customerId: customer.id,
          status: 'FAILED',
          totalAmount: 100000n,
          idempotencyKey: randomUUID(),
          requestHash: 'e'.repeat(64),
          orderItems: {
            create: [
              {
                productId: product.id,
                productType,
                quantity: 1,
                unitPrice: 100000n,
                totalAmount: 100000n,
                subscriptionDurationDays: productType === 'SUBSCRIPTION' ? 30 : null,
                status: 'FAILED',
                attempts: 3,
                maxAttempts: 3,
                failureReason: 'fulfillment attempts exhausted',
              },
            ],
          },
        },
        include: { orderItems: true },
      });
      await prisma.payment.create({
        data: {
          orderId: order.id,
          amount: order.totalAmount,
          status: 'SUCCEEDED',
          reference: `pay_${order.id}`,
          paidAt: new Date(),
        },
      });
      const item = order.orderItems[0];
      if (!item) throw new Error('Retry item missing');
      await http().post(`/api/v1/orders/${order.id}/items/${item.id}/retry`).expect(202);
      const completed = await waitFor(
        () => prisma.orderItem.findUniqueOrThrow({ where: { id: item.id } }),
        (row) => row.status === 'COMPLETED',
      );
      expect(completed.attempts).toBe(4);
      if (productType === 'DIGITAL') {
        expect(await prisma.digitalEntitlement.count({ where: { orderItemId: item.id } })).toBe(1);
      } else {
        expect(await prisma.subscriptionActivation.count({ where: { orderItemId: item.id } })).toBe(1);
      }
      await http().post(`/api/v1/orders/${order.id}/items/${item.id}/retry`).expect(409);
      if (productType === 'DIGITAL') {
        expect(await prisma.digitalEntitlement.count({ where: { orderItemId: item.id } })).toBe(1);
      } else {
        expect(await prisma.subscriptionActivation.count({ where: { orderItemId: item.id } })).toBe(1);
      }
    }
  });
});
