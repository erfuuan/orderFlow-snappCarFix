import { randomUUID } from 'node:crypto';
import { ConfigModule } from '@nestjs/config';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test, type TestingModule } from '@nestjs/testing';
import request from 'supertest';
import { authedRequest, signupAccessToken } from './e2e-auth.js';
import { loadAppModule } from './load-app-module.js';
import configuration from '../src/config/configuration.js';
import { ENV_FILE, validateEnv } from '../src/config/env.validation.js';

describe('Order cancellation (e2e)', () => {
  const originalArgv = process.argv;
  let app: NestExpressApplication;
  let prisma: import('../src/database/prisma.service.js').PrismaService;
  let payments: import('../src/modules/payments/payments.service.js').PaymentsService;
  let worker: import('../src/modules/payments/payment-worker.service.js').PaymentWorkerService;
  let paymentModule: TestingModule;
  let orderCancelTestHooks: typeof import('../src/modules/orders/order-cancel.constants.js').orderCancelTestHooks;
  let accessToken = '';
  const cleanup: Array<() => Promise<void>> = [];

  beforeAll(async () => {
    process.env.PAYMENT_SIMULATION_SUCCESS_RATE = '100';
    process.env.PAYMENT_SIMULATION_FAILURE_RATE = '0';
    process.env.PAYMENT_SIMULATION_TIMEOUT_RATE = '0';
    const { AppModule } = await loadAppModule('--backend');
    const { configureHttpApp } = await import('../src/common/http-app.js');
    const { PrismaService } = await import('../src/database/prisma.service.js');
    ({ orderCancelTestHooks } = await import('../src/modules/orders/order-cancel.constants.js'));
    const moduleRef = await Test.createTestingModule({ imports: [AppModule.forRoot()] }).compile();
    app = moduleRef.createNestApplication<NestExpressApplication>({ logger: false });
    configureHttpApp(app);
    await app.init();
    prisma = app.get(PrismaService);
    accessToken = await signupAccessToken(app);

    const { DatabaseModule } = await import('../src/database/database.module.js');
    const { RedisModule } = await import('../src/infrastructure/redis/redis.module.js');
    const { OutboxService } = await import('../src/infrastructure/outbox/services/outbox.service.js');
    const { OrderEventsService } = await import('../src/modules/order-events/order-events.service.js');
    const { PaymentProviderService } = await import('../src/modules/payments/payment-provider.service.js');
    const { PaymentWorkerService } = await import('../src/modules/payments/payment-worker.service.js');
    const { PaymentsService } = await import('../src/modules/payments/payments.service.js');

    paymentModule = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          envFilePath: [ENV_FILE, '.env', '../.env'],
          load: [configuration],
          validate: validateEnv,
        }),
        DatabaseModule,
        RedisModule,
      ],
      providers: [OutboxService, OrderEventsService, PaymentsService, PaymentProviderService, PaymentWorkerService],
    })
      .setLogger({ log() {}, error() {}, warn() {} })
      .compile();
    await paymentModule.init();
    payments = paymentModule.get(PaymentsService);
    worker = paymentModule.get(PaymentWorkerService);
  }, 40_000);

  afterEach(async () => {
    orderCancelTestHooks.afterOrderLock = undefined;
    orderCancelTestHooks.afterPaymentLock = undefined;
    orderCancelTestHooks.afterItemLock = undefined;
    orderCancelTestHooks.afterStatusUpdate = undefined;
    orderCancelTestHooks.afterCancelEvent = undefined;
    while (cleanup.length > 0) await cleanup.pop()?.();
  });

  afterAll(async () => {
    await paymentModule?.close();
    await app?.close();
    process.argv = originalArgv;
  });

  const http = () => authedRequest(app, accessToken);

  async function createPendingOrder() {
    const customer = await http().post('/api/v1/customers').send({ firstName: 'لغو', lastName: 'سفارش' }).expect(201);
    const product = await http()
      .post('/api/v1/products')
      .send({ name: `دیجیتال ${randomUUID()}`, type: 'DIGITAL', price: '100000' })
      .expect(201);
    const created = await http()
      .post('/api/v1/orders')
      .set('Idempotency-Key', randomUUID())
      .send({ customerId: customer.body.id, items: [{ productId: product.body.id, quantity: 1 }] })
      .expect(201);
    const order = await prisma.order.findUniqueOrThrow({
      where: { id: created.body.id },
      include: { payment: true, orderItems: true },
    });
    cleanup.push(async () => {
      await prisma.processedMessage.deleteMany({
        where: { consumerName: 'payment-consumer', messageId: { startsWith: order.payment?.id.slice(0, 8) ?? order.id.slice(0, 8) } },
      });
      await prisma.outboxEvent.deleteMany({
        where: { OR: [{ aggregateId: order.payment?.id }, { aggregateId: { in: order.orderItems.map((item) => item.id) } }] },
      });
      await prisma.orderEvent.deleteMany({ where: { orderId: order.id } });
      await prisma.digitalEntitlement.deleteMany({ where: { orderItemId: { in: order.orderItems.map((item) => item.id) } } });
      await prisma.orderItem.deleteMany({ where: { orderId: order.id } });
      await prisma.payment.deleteMany({ where: { orderId: order.id } });
      await prisma.order.deleteMany({ where: { id: order.id } });
    });
    return order;
  }

  async function createPersistedOrder(options: {
    orderStatus: 'PENDING' | 'PAYMENT_PROCESSING' | 'PAID' | 'PROCESSING' | 'COMPLETED' | 'PARTIALLY_FAILED' | 'FAILED' | 'CANCELLED';
    paymentStatus: 'PENDING' | 'PROCESSING' | 'SUCCEEDED' | 'FAILED' | 'TIMEOUT' | 'CANCELLED';
    itemStatus?: 'PENDING' | 'PROCESSING' | 'COMPLETED' | 'FAILED' | 'CANCELLED';
    attempts?: number;
  }) {
    const customer = await prisma.customer.create({ data: { firstName: 'لغو', lastName: 'وضعیت' } });
    const product = await prisma.product.create({
      data: { name: `دیجیتال ${randomUUID()}`, type: 'DIGITAL', price: 100000n },
    });
    const itemStatus = options.itemStatus ?? (options.orderStatus === 'PENDING' ? 'PENDING' : 'COMPLETED');
    const order = await prisma.order.create({
      data: {
        customerId: customer.id,
        status: options.orderStatus,
        totalAmount: 100000n,
        idempotencyKey: randomUUID(),
        requestHash: 'd'.repeat(64),
        completedAt: options.orderStatus === 'COMPLETED' ? new Date() : null,
        failureReason: options.orderStatus === 'FAILED' || options.orderStatus === 'PARTIALLY_FAILED' ? 'fulfillment failed' : null,
        orderItems: {
          create: [
            {
              productId: product.id,
              productType: 'DIGITAL',
              quantity: 1,
              unitPrice: 100000n,
              totalAmount: 100000n,
              status: itemStatus,
              completedAt: itemStatus === 'COMPLETED' ? new Date() : null,
              failureReason: itemStatus === 'FAILED' ? 'fulfillment failed' : null,
            },
          ],
        },
      },
      include: { orderItems: true },
    });
    const payment = await prisma.payment.create({
      data: {
        orderId: order.id,
        amount: order.totalAmount,
        status: options.paymentStatus,
        reference: `pay_${order.id}`,
        attempts: options.attempts ?? (options.paymentStatus === 'PENDING' ? 0 : 1),
        paidAt: options.paymentStatus === 'SUCCEEDED' ? new Date() : null,
        processingToken: options.paymentStatus === 'PROCESSING' ? randomUUID() : null,
        processingExpiresAt: options.paymentStatus === 'PROCESSING' ? new Date(Date.now() + 60_000) : null,
      },
    });
    cleanup.push(async () => {
      await prisma.outboxEvent.deleteMany({
        where: { OR: [{ aggregateId: payment.id }, { aggregateId: { in: order.orderItems.map((item) => item.id) } }] },
      });
      await prisma.orderEvent.deleteMany({ where: { orderId: order.id } });
      await prisma.orderItem.deleteMany({ where: { orderId: order.id } });
      await prisma.payment.deleteMany({ where: { id: payment.id } });
      await prisma.order.deleteMany({ where: { id: order.id } });
      await prisma.product.deleteMany({ where: { id: product.id } });
      await prisma.customer.deleteMany({ where: { id: customer.id } });
    });
    const item = order.orderItems[0];
    if (!item) throw new Error('Expected order item');
    return { order, payment, item };
  }

  function firstItemId(order: { orderItems: Array<{ id: string }> }): string {
    const item = order.orderItems[0];
    if (!item) throw new Error('Expected order item');
    return item.id;
  }

  it('requires bearer authentication', async () => {
    const order = await createPendingOrder();
    await request(app.getHttpServer()).post(`/api/v1/orders/${order.id}/cancel`).expect(401);
  });

  it('returns 404 for a missing order', async () => {
    await http().post(`/api/v1/orders/${randomUUID()}/cancel`).expect(404);
  });

  it('cancels a pending unpaid order before payment starts', async () => {
    const order = await createPendingOrder();
    const payment = order.payment!;
    const response = await http().post(`/api/v1/orders/${order.id}/cancel`).expect(200);
    expect(response.body.status).toBe('CANCELLED');
    expect(response.body.payment.status).toBe('CANCELLED');
    expect(response.body.payment.amount).toBe(payment.amount.toString());
    expect(response.body.payment.reference).toBe(payment.reference);
    expect(response.body.payment.attempts).toBe(0);
    expect(response.body.items.every((item: { status: string }) => item.status === 'CANCELLED')).toBe(true);
    expect(response.body.events.some((event: { eventType: string }) => event.eventType === 'ORDER_CANCELLED')).toBe(true);
    expect(await prisma.orderEvent.count({ where: { orderId: order.id, eventType: 'ORDER_CANCELLED' } })).toBe(1);
    expect(await prisma.outboxEvent.count({ where: { aggregateId: payment.id, eventType: 'PAYMENT_REQUESTED' } })).toBe(1);
    expect(await prisma.digitalEntitlement.count({ where: { orderItemId: firstItemId(order) } })).toBe(0);
  });

  it('returns the existing cancelled state for duplicate cancellation', async () => {
    const order = await createPendingOrder();
    await http().post(`/api/v1/orders/${order.id}/cancel`).expect(200);
    const second = await http().post(`/api/v1/orders/${order.id}/cancel`).expect(200);
    expect(second.body.status).toBe('CANCELLED');
    expect(await prisma.orderEvent.count({ where: { orderId: order.id, eventType: 'ORDER_CANCELLED' } })).toBe(1);
  });

  it('lets concurrent cancellation requests produce exactly one transition', { timeout: 30_000 }, async () => {
    const order = await createPendingOrder();
    const results = await Promise.all(Array.from({ length: 12 }, () => http().post(`/api/v1/orders/${order.id}/cancel`)));
    expect(results.every((row) => row.status === 200)).toBe(true);
    expect(results.every((row) => row.body.status === 'CANCELLED')).toBe(true);
    expect(await prisma.orderEvent.count({ where: { orderId: order.id, eventType: 'ORDER_CANCELLED' } })).toBe(1);
    expect((await prisma.payment.findUniqueOrThrow({ where: { orderId: order.id } })).status).toBe('CANCELLED');
  });

  it('rejects paid, processing, completed, failed and partially failed orders', async () => {
    const cases = [
      { orderStatus: 'PAID' as const, paymentStatus: 'SUCCEEDED' as const, itemStatus: 'PENDING' as const },
      { orderStatus: 'PAYMENT_PROCESSING' as const, paymentStatus: 'PROCESSING' as const, itemStatus: 'PENDING' as const },
      { orderStatus: 'PROCESSING' as const, paymentStatus: 'SUCCEEDED' as const, itemStatus: 'PENDING' as const },
      { orderStatus: 'COMPLETED' as const, paymentStatus: 'SUCCEEDED' as const, itemStatus: 'COMPLETED' as const },
      { orderStatus: 'FAILED' as const, paymentStatus: 'FAILED' as const, itemStatus: 'CANCELLED' as const },
      { orderStatus: 'PARTIALLY_FAILED' as const, paymentStatus: 'SUCCEEDED' as const, itemStatus: 'FAILED' as const },
      { orderStatus: 'PAYMENT_PROCESSING' as const, paymentStatus: 'TIMEOUT' as const, itemStatus: 'PENDING' as const },
    ];
    for (const current of cases) {
      const fixture = await createPersistedOrder(current);
      await http().post(`/api/v1/orders/${fixture.order.id}/cancel`).expect(409);
      expect((await prisma.order.findUniqueOrThrow({ where: { id: fixture.order.id } })).status).toBe(current.orderStatus);
      expect((await prisma.payment.findUniqueOrThrow({ where: { id: fixture.payment.id } })).status).toBe(current.paymentStatus);
    }
  });

  it('rolls back cancellation when a later write fails', async () => {
    const order = await createPendingOrder();
    orderCancelTestHooks.afterStatusUpdate = () => {
      throw new Error('injected after cancel update');
    };
    await http().post(`/api/v1/orders/${order.id}/cancel`).expect(500);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe('PENDING');
    expect((await prisma.payment.findUniqueOrThrow({ where: { orderId: order.id } })).status).toBe('PENDING');
    expect((await prisma.orderItem.findUniqueOrThrow({ where: { id: firstItemId(order) } })).status).toBe('PENDING');
    expect(await prisma.orderEvent.count({ where: { orderId: order.id, eventType: 'ORDER_CANCELLED' } })).toBe(0);
  });

  it('returns 409 when the payment worker claims first', { timeout: 30_000 }, async () => {
    const order = await createPendingOrder();
    const payment = order.payment!;
    const claimed = await payments.claimForCharge({
      paymentId: payment.id,
      orderId: order.id,
      leaseDurationMs: 60_000,
      maxAttempts: 5,
      correlationId: order.id,
    });
    expect(claimed.kind).toBe('claimed');
    await http().post(`/api/v1/orders/${order.id}/cancel`).expect(409);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe('PAYMENT_PROCESSING');
    expect((await prisma.payment.findUniqueOrThrow({ where: { id: payment.id } })).status).toBe('PROCESSING');
  });

  it('prevents payment from starting when cancellation commits first', { timeout: 30_000 }, async () => {
    const order = await createPendingOrder();
    const payment = order.payment!;
    await http().post(`/api/v1/orders/${order.id}/cancel`).expect(200);
    const claim = await payments.claimForCharge({
      paymentId: payment.id,
      orderId: order.id,
      leaseDurationMs: 60_000,
      maxAttempts: 5,
      correlationId: order.id,
    });
    expect(claim.kind).toBe('terminal');
    expect((await prisma.payment.findUniqueOrThrow({ where: { id: payment.id } })).status).toBe('CANCELLED');
    expect((await prisma.payment.findUniqueOrThrow({ where: { id: payment.id } })).attempts).toBe(0);
  });

  it('serializes a cancellation race with the payment worker claim', { timeout: 30_000 }, async () => {
    const order = await createPendingOrder();
    const payment = order.payment!;
    const [cancelResult, claimResult] = await Promise.all([
      http().post(`/api/v1/orders/${order.id}/cancel`),
      payments.claimForCharge({
        paymentId: payment.id,
        orderId: order.id,
        leaseDurationMs: 60_000,
        maxAttempts: 5,
        correlationId: order.id,
      }),
    ]);
    const storedOrder = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    const storedPayment = await prisma.payment.findUniqueOrThrow({ where: { id: payment.id } });
    if (cancelResult.status === 200) {
      expect(claimResult.kind).not.toBe('claimed');
      expect(storedOrder.status).toBe('CANCELLED');
      expect(storedPayment.status).toBe('CANCELLED');
      expect(storedPayment.attempts).toBe(0);
    } else {
      expect(cancelResult.status).toBe(409);
      expect(claimResult.kind).toBe('claimed');
      expect(storedPayment.status).toBe('PROCESSING');
      expect(storedOrder.status).toBe('PAYMENT_PROCESSING');
    }
    expect(await prisma.digitalEntitlement.count({ where: { orderItemId: firstItemId(order) } })).toBe(0);
  });

  it('acks delayed and duplicate payment messages after cancellation', async () => {
    const order = await createPendingOrder();
    const payment = order.payment!;
    await http().post(`/api/v1/orders/${order.id}/cancel`).expect(200);
    const firstId = randomUUID();
    const secondId = randomUUID();
    cleanup.push(async () => {
      await prisma.processedMessage.deleteMany({ where: { messageId: { in: [firstId, secondId] } } });
    });
    const envelope = {
      eventType: 'PAYMENT_REQUESTED' as const,
      version: 1,
      correlationId: order.id,
      occurredAt: new Date().toISOString(),
      payload: { orderId: order.id, paymentId: payment.id },
    };
    await expect(worker.processRequested({ ...envelope, messageId: firstId })).resolves.toEqual({ action: 'ack' });
    await expect(worker.processRequested({ ...envelope, messageId: firstId })).resolves.toEqual({ action: 'ack' });
    await expect(worker.processRequested({ ...envelope, messageId: secondId })).resolves.toEqual({ action: 'ack' });
    expect((await prisma.payment.findUniqueOrThrow({ where: { id: payment.id } })).status).toBe('CANCELLED');
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe('CANCELLED');
    expect(await prisma.outboxEvent.count({ where: { aggregateId: firstItemId(order) } })).toBe(0);
    expect(await prisma.processedMessage.count({ where: { messageId: { in: [firstId, secondId] } } })).toBe(2);
  });

  it('does not recover or charge cancelled payments', async () => {
    const order = await createPendingOrder();
    const payment = order.payment!;
    await http().post(`/api/v1/orders/${order.id}/cancel`).expect(200);
    await prisma.payment.update({
      where: { id: payment.id },
      data: { createdAt: new Date(Date.now() - 120_000) },
    });
    const stale = await payments.claimStalePending(50, 60_000);
    expect(stale.find((row) => row.paymentId === payment.id)).toBeUndefined();
    const recovered = await payments.claimRecoverable(50, 60_000, 5);
    expect(recovered.find((row) => row.id === payment.id)).toBeUndefined();
    await worker.processPendingRecovery(payment.id, order.id);
    const stored = await prisma.payment.findUniqueOrThrow({ where: { id: payment.id } });
    expect(stored.status).toBe('CANCELLED');
    expect(stored.attempts).toBe(0);
    expect(stored.paidAt).toBeNull();
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe('CANCELLED');
  });
});
