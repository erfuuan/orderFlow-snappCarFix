import { randomUUID } from 'node:crypto';
import { Test, type TestingModule } from '@nestjs/testing';
import { initTestModule, testConfigModule, runCleanup } from './load-app-module.js';
import { DatabaseModule } from '../src/database/database.module.js';
import { PrismaService } from '../src/database/prisma.service.js';
import { OutboxService } from '../src/infrastructure/outbox/services/outbox.service.js';
import { RedisModule } from '../src/infrastructure/redis/redis.module.js';
import { OrderEventsService } from '../src/modules/order-events/order-events.service.js';
import { PaymentProviderService } from '../src/modules/payments/payment-provider.service.js';
import { PaymentWorkerService } from '../src/modules/payments/payment-worker.service.js';
import { PaymentsService } from '../src/modules/payments/payments.service.js';
import { FULFILLMENT_EVENT_BY_PRODUCT_TYPE, OUTBOX_AGGREGATE_ORDER_ITEM } from '../src/modules/payments/payment.constants.js';

const LEASE_MS = 60_000;

describe('Payment PostgreSQL processing (e2e)', () => {
  let moduleRef: TestingModule;
  let prisma: PrismaService;
  let payments: PaymentsService;
  let worker: PaymentWorkerService;
  let provider: PaymentProviderService;
  const cleanup: Array<() => Promise<void>> = [];

  beforeAll(async () => {
    moduleRef = await initTestModule(Test.createTestingModule({
      imports: [
        testConfigModule(),
        DatabaseModule,
        RedisModule,
      ],
      providers: [OutboxService, OrderEventsService, PaymentsService, PaymentProviderService, PaymentWorkerService],
    }));
    prisma = moduleRef.get(PrismaService);
    payments = moduleRef.get(PaymentsService);
    worker = moduleRef.get(PaymentWorkerService);
    provider = moduleRef.get(PaymentProviderService);
  });

  afterEach(async () => {
    await runCleanup(cleanup);
  });

  afterAll(async () => {
    await moduleRef?.close();
  });

  async function createFixture(itemCount = 1) {
    const customer = await prisma.customer.create({
      data: { firstName: 'پرداخت', lastName: 'تست' },
    });
    const products = await Promise.all(
      Array.from({ length: itemCount }, (_, index) =>
        prisma.product.create({
          data: {
            name: `کالا ${index} ${randomUUID()}`,
            type: index === 1 ? 'SUBSCRIPTION' : index === 2 ? 'PHYSICAL' : 'DIGITAL',
            price: 100000n,
            subscriptionDurationDays: index === 1 ? 30 : null,
          },
        }),
      ),
    );
    const order = await prisma.order.create({
      data: {
        customerId: customer.id,
        status: 'PENDING',
        totalAmount: 100000n * BigInt(itemCount),
        idempotencyKey: randomUUID(),
        requestHash: 'a'.repeat(64),
        orderItems: {
          create: products.map((product) => ({
            productId: product.id,
            productType: product.type,
            quantity: 1,
            unitPrice: product.price,
            totalAmount: product.price,
            subscriptionDurationDays: product.subscriptionDurationDays,
            status: 'PENDING',
          })),
        },
      },
      include: { orderItems: true },
    });
    const payment = await prisma.payment.create({
      data: {
        orderId: order.id,
        amount: order.totalAmount,
        status: 'PENDING',
        reference: `pay_${order.id}`,
      },
    });
    cleanup.push(async () => {
      await prisma.processedMessage.deleteMany({
        where: { consumerName: 'payment-consumer', messageId: { startsWith: payment.id.slice(0, 8) } },
      });
      await prisma.outboxEvent.deleteMany({
        where: { OR: [{ aggregateId: payment.id }, { aggregateId: { in: order.orderItems.map((item) => item.id) } }] },
      });
      await prisma.orderEvent.deleteMany({ where: { orderId: order.id } });
      await prisma.orderItem.deleteMany({ where: { orderId: order.id } });
      await prisma.payment.deleteMany({ where: { id: payment.id } });
      await prisma.order.deleteMany({ where: { id: order.id } });
      await prisma.product.deleteMany({ where: { id: { in: products.map((product) => product.id) } } });
      await prisma.customer.deleteMany({ where: { id: customer.id } });
    });
    return { customer, order, payment, products };
  }

  async function findReference(status: 'SUCCEEDED' | 'FAILED' | 'TIMEOUT') {
    for (let index = 0; index < 4000; index += 1) {
      const orderId = randomUUID();
      const reference = `pay_${orderId}`;
      const result = await provider.charge(reference, 100000n);
      if (result.status === status) return { orderId, reference };
    }
    throw new Error(`No ${status} reference found`);
  }

  it('allows only one concurrent claim for a pending payment', async () => {
    const { order, payment } = await createFixture();
    const results = await Promise.all(
      Array.from({ length: 20 }, () =>
        payments.claimForCharge({
          paymentId: payment.id,
          orderId: order.id,
          leaseDurationMs: LEASE_MS,
          maxAttempts: 5,
          correlationId: order.id,
        }),
      ),
    );
    const claimed = results.filter((result) => result.kind === 'claimed');
    expect(claimed).toHaveLength(1);
    const stored = await prisma.payment.findUniqueOrThrow({ where: { id: payment.id } });
    expect(stored.status).toBe('PROCESSING');
    expect(stored.attempts).toBe(1);
    expect(stored.processingToken).toBe(claimed[0] && claimed[0].kind === 'claimed' ? claimed[0].claimed.processingToken : null);
  });

  it('finalizes a successful payment once and creates one fulfillment event per item', async () => {
    const ids = await findReference('SUCCEEDED');
    const customer = await prisma.customer.create({
      data: { firstName: 'موفق', lastName: 'موفق' },
    });
    const products = await Promise.all(
      (['DIGITAL', 'SUBSCRIPTION', 'PHYSICAL'] as const).map((type) =>
        prisma.product.create({
          data: {
            name: `${type} ${randomUUID()}`,
            type,
            price: 100000n,
            subscriptionDurationDays: type === 'SUBSCRIPTION' ? 30 : null,
          },
        }),
      ),
    );
    const order = await prisma.order.create({
      data: {
        id: ids.orderId,
        customerId: customer.id,
        status: 'PENDING',
        totalAmount: 300000n,
        idempotencyKey: randomUUID(),
        requestHash: 'b'.repeat(64),
        orderItems: {
          create: products.map((product) => ({
            productId: product.id,
            productType: product.type,
            quantity: 1,
            unitPrice: product.price,
            totalAmount: product.price,
            subscriptionDurationDays: product.subscriptionDurationDays,
          })),
        },
      },
      include: { orderItems: true },
    });
    const payment = await prisma.payment.create({
      data: { orderId: order.id, amount: 300000n, status: 'PENDING', reference: ids.reference },
    });
    cleanup.push(async () => {
      await prisma.processedMessage.deleteMany({ where: { messageId: { in: [payment.id, `${payment.id}-b`] } } });
      await prisma.outboxEvent.deleteMany({ where: { aggregateId: { in: order.orderItems.map((item) => item.id) } } });
      await prisma.orderEvent.deleteMany({ where: { orderId: order.id } });
      await prisma.orderItem.deleteMany({ where: { orderId: order.id } });
      await prisma.payment.deleteMany({ where: { id: payment.id } });
      await prisma.order.deleteMany({ where: { id: order.id } });
      await prisma.product.deleteMany({ where: { id: { in: products.map((product) => product.id) } } });
      await prisma.customer.deleteMany({ where: { id: customer.id } });
    });

    const envelope = {
      messageId: payment.id,
      eventType: 'PAYMENT_REQUESTED' as const,
      version: 1,
      correlationId: order.id,
      occurredAt: new Date().toISOString(),
      payload: { orderId: order.id, paymentId: payment.id },
    };
    await worker.processRequested(envelope);
    await worker.processRequested(envelope);
    await worker.processRequested({ ...envelope, messageId: `${payment.id}-b`.slice(0, 36).padEnd(36, 'a') });

    const stored = await prisma.payment.findUniqueOrThrow({ where: { id: payment.id } });
    expect(stored.status).toBe('SUCCEEDED');
    expect(stored.paidAt).not.toBeNull();
    expect(stored.processingToken).toBeNull();
    expect(stored.reference).toBe(ids.reference);
    const paidOrder = await prisma.order.findUniqueOrThrow({ where: { id: order.id }, include: { orderItems: true } });
    expect(paidOrder.status).toBe('PAID');
    expect(paidOrder.orderItems.every((item) => item.status === 'PENDING')).toBe(true);
    expect(await prisma.orderEvent.count({ where: { orderId: order.id, eventType: 'PAYMENT_SUCCEEDED' } })).toBe(1);
    expect(
      await prisma.outboxEvent.count({
        where: { aggregateId: { in: order.orderItems.map((item) => item.id) } },
      }),
    ).toBe(3);
  });

  it('protects a newer owner from a stale worker finalization', async () => {
    const { order, payment } = await createFixture();
    const first = await payments.claimForCharge({
      paymentId: payment.id,
      orderId: order.id,
      leaseDurationMs: LEASE_MS,
      maxAttempts: 5,
      correlationId: order.id,
    });
    expect(first.kind).toBe('claimed');
    if (first.kind !== 'claimed') return;
    await prisma.$executeRaw`
      UPDATE payments
      SET processing_expires_at = NOW() - INTERVAL '1 second'
      WHERE id = ${payment.id}::uuid
    `;
    const recovered = await payments.claimRecoverable(50, LEASE_MS, 5);
    const owned = recovered.find((row) => row.id === payment.id);
    expect(owned).toBeDefined();
    const stale = await payments.finalizeSuccess({
      paymentId: payment.id,
      orderId: order.id,
      processingToken: first.claimed.processingToken,
      correlationId: order.id,
    });
    expect(stale).toBe('ownership-lost');
    const current = await prisma.payment.findUniqueOrThrow({ where: { id: payment.id } });
    expect(current.processingToken).toBe(owned?.processingToken);
    expect(current.status).toBe('PROCESSING');
  });

  it('keeps timeout payments unresolved after reconciliation is exhausted', async () => {
    const { order, payment } = await createFixture();
    await prisma.payment.update({
      where: { id: payment.id },
      data: {
        status: 'TIMEOUT',
        nextRetryAt: new Date(Date.now() - 1000),
        reconciliationAttempts: 5,
        failureReason: 'payment provider timed out',
      },
    });
    await prisma.order.update({ where: { id: order.id }, data: { status: 'PAYMENT_PROCESSING' } });
    const claimed = await payments.claimRecoverable(20, LEASE_MS, 5);
    expect(claimed.find((row) => row.id === payment.id)).toBeUndefined();
    const stored = await prisma.payment.findUniqueOrThrow({ where: { id: payment.id } });
    expect(stored.status).toBe('TIMEOUT');
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe('PAYMENT_PROCESSING');
    expect(await prisma.outboxEvent.count({ where: { payload: { path: ['orderId'], equals: order.id } } })).toBe(0);
  });

  it('deduplicates concurrent deliveries that use different message ids', async () => {
    const ids = await findReference('SUCCEEDED');
    const { order, payment } = await createOwnedFixture(ids.orderId, ids.reference, 1);
    const first = {
      messageId: randomUUID(),
      eventType: 'PAYMENT_REQUESTED' as const,
      version: 1,
      correlationId: order.id,
      occurredAt: new Date().toISOString(),
      payload: { orderId: order.id, paymentId: payment.id },
    };
    const second = { ...first, messageId: randomUUID() };
    cleanup.push(async () => {
      await prisma.processedMessage.deleteMany({ where: { messageId: { in: [first.messageId, second.messageId] } } });
    });
    await Promise.all([worker.processRequested(first), worker.processRequested(second)]);
    const stored = await prisma.payment.findUniqueOrThrow({ where: { id: payment.id } });
    expect(stored.status).toBe('SUCCEEDED');
    expect(await prisma.orderEvent.count({ where: { orderId: order.id, eventType: 'PAYMENT_SUCCEEDED' } })).toBe(1);
    expect(await prisma.outboxEvent.count({ where: { aggregateId: { in: order.orderItems.map((item) => item.id) } } })).toBe(1);
  });

  it('preserves an existing fulfillment event and batches missing events for a large order', async () => {
    const { order, payment } = await createFixture(40);
    const firstItem = order.orderItems[0];
    const existingId = randomUUID();
    await prisma.outboxEvent.create({ data: {
      eventId: existingId,
      eventType: FULFILLMENT_EVENT_BY_PRODUCT_TYPE[firstItem.productType],
      aggregateType: OUTBOX_AGGREGATE_ORDER_ITEM,
      aggregateId: firstItem.id,
      payload: { orderId: order.id, orderItemId: firstItem.id, expectedAttempts: 0 },
    } });
    const claim = await payments.claimForCharge({ paymentId: payment.id, orderId: order.id,
      leaseDurationMs: LEASE_MS, maxAttempts: 5, correlationId: order.id });
    expect(claim.kind).toBe('claimed');
    if (claim.kind !== 'claimed') return;
    expect(await payments.finalizeSuccess({ paymentId: payment.id, orderId: order.id,
      processingToken: claim.claimed.processingToken, correlationId: order.id })).toBe('finalized');
    const events = await prisma.outboxEvent.findMany({ where: { aggregateId: { in: order.orderItems.map((item) => item.id) } } });
    expect(events).toHaveLength(40);
    expect(events.find((event) => event.aggregateId === firstItem.id)?.eventId).toBe(existingId);
    expect(events.every((event) => (event.payload as { orderId?: string }).orderId === order.id)).toBe(true);
  });

  it('rolls back a failed success finalization and leaves the payment recoverable', async () => {
    const ids = await findReference('SUCCEEDED');
    const { order, payment } = await createOwnedFixture(ids.orderId, ids.reference, 2);
    const outbox = moduleRef.get(OutboxService);
    const original = outbox.insertMany.bind(outbox);
    const spy = vi.spyOn(outbox, 'insertMany').mockImplementation(async (inputs, tx) => {
      await original(inputs, tx);
      throw new Error('injected fulfillment failure');
    });
    const envelope = {
      messageId: randomUUID(),
      eventType: 'PAYMENT_REQUESTED' as const,
      version: 1,
      correlationId: order.id,
      occurredAt: new Date().toISOString(),
      payload: { orderId: order.id, paymentId: payment.id },
    };
    cleanup.push(async () => {
      await prisma.processedMessage.deleteMany({ where: { messageId: envelope.messageId } });
    });
    await expect(worker.processRequested(envelope)).resolves.toEqual({
      action: 'retry',
      reason: expect.stringContaining('injected fulfillment failure'),
    });
    spy.mockRestore();
    const stored = await prisma.payment.findUniqueOrThrow({ where: { id: payment.id } });
    expect(stored.status).toBe('PROCESSING');
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe('PAYMENT_PROCESSING');
    expect(await prisma.outboxEvent.count({ where: { aggregateId: { in: order.orderItems.map((item) => item.id) } } })).toBe(0);
    expect(await prisma.processedMessage.count({ where: { messageId: envelope.messageId } })).toBe(0);
  });

  it('fails a payment, cancels pending items and creates no fulfillment events', async () => {
    const ids = await findReference('FAILED');
    const { order, payment } = await createOwnedFixture(ids.orderId, ids.reference, 2);
    const messageId = randomUUID();
    cleanup.push(async () => {
      await prisma.processedMessage.deleteMany({ where: { messageId } });
    });
    await worker.processRequested({
      messageId,
      eventType: 'PAYMENT_REQUESTED',
      version: 1,
      correlationId: order.id,
      occurredAt: new Date().toISOString(),
      payload: { orderId: order.id, paymentId: payment.id },
    });
    const stored = await prisma.order.findUniqueOrThrow({ where: { id: order.id }, include: { payment: true, orderItems: true } });
    expect(stored.status).toBe('FAILED');
    expect(stored.payment?.status).toBe('FAILED');
    expect(stored.orderItems.every((item) => item.status === 'CANCELLED')).toBe(true);
    expect(await prisma.outboxEvent.count({ where: { aggregateId: { in: order.orderItems.map((item) => item.id) } } })).toBe(0);
    expect(await prisma.orderEvent.count({ where: { orderId: order.id, eventType: 'PAYMENT_FAILED' } })).toBe(1);
    expect(await prisma.orderEvent.count({ where: { orderId: order.id, eventType: 'ORDER_FAILED' } })).toBe(1);
  });

  it('persists a timeout without failing the order, then reconciles the same reference', async () => {
    const ids = await findReference('TIMEOUT');
    const { order, payment } = await createOwnedFixture(ids.orderId, ids.reference, 1);
    const messageId = randomUUID();
    cleanup.push(async () => {
      await prisma.processedMessage.deleteMany({ where: { messageId } });
    });
    await worker.processRequested({
      messageId,
      eventType: 'PAYMENT_REQUESTED',
      version: 1,
      correlationId: order.id,
      occurredAt: new Date().toISOString(),
      payload: { orderId: order.id, paymentId: payment.id },
    });
    const timedOut = await prisma.payment.findUniqueOrThrow({ where: { id: payment.id } });
    expect(timedOut.status).toBe('TIMEOUT');
    expect(timedOut.reference).toBe(ids.reference);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe('PAYMENT_PROCESSING');
    expect(await prisma.outboxEvent.count({ where: { aggregateId: { in: order.orderItems.map((item) => item.id) } } })).toBe(0);

    await prisma.payment.update({ where: { id: payment.id }, data: { nextRetryAt: new Date(Date.now() - 1000) } });
    const claimed = await payments.claimRecoverable(50, LEASE_MS, 5);
    const owned = claimed.find((row) => row.id === payment.id);
    expect(owned).toBeDefined();
    if (!owned) return;
    await worker.reconcileClaimed(owned, order.id);
    const resolved = await prisma.payment.findUniqueOrThrow({ where: { id: payment.id } });
    expect(['SUCCEEDED', 'FAILED']).toContain(resolved.status);
    expect(resolved.reference).toBe(ids.reference);
    expect(await prisma.orderEvent.count({ where: { orderId: order.id, eventType: 'PAYMENT_TIMEOUT' } })).toBe(1);
  });

  it('recovers an expired processing lease by reconciling the original reference', async () => {
    const ids = await findReference('SUCCEEDED');
    const { order, payment } = await createOwnedFixture(ids.orderId, ids.reference, 1);
    const claimed = await payments.claimForCharge({
      paymentId: payment.id,
      orderId: order.id,
      leaseDurationMs: LEASE_MS,
      maxAttempts: 5,
      correlationId: order.id,
    });
    expect(claimed.kind).toBe('claimed');
    await prisma.$executeRaw`
      UPDATE payments
      SET processing_expires_at = NOW() - INTERVAL '1 second'
      WHERE id = ${payment.id}::uuid
    `;
    const recovered = await payments.claimRecoverable(50, LEASE_MS, 5);
    const owned = recovered.find((row) => row.id === payment.id);
    expect(owned).toBeDefined();
    if (!owned) return;
    await worker.reconcileClaimed(owned, order.id);
    const stored = await prisma.payment.findUniqueOrThrow({ where: { id: payment.id } });
    expect(stored.status).toBe('SUCCEEDED');
    expect(stored.reference).toBe(ids.reference);
    expect(await prisma.outboxEvent.count({ where: { aggregateId: { in: order.orderItems.map((item) => item.id) } } })).toBe(1);
  });

  async function createOwnedFixture(orderId: string, reference: string, itemCount: number) {
    const customer = await prisma.customer.create({
      data: { firstName: 'پرداخت', lastName: 'تست' },
    });
    const products = await Promise.all(
      Array.from({ length: itemCount }, (_, index) =>
        prisma.product.create({
          data: {
            name: `کالا ${index} ${randomUUID()}`,
            type: 'DIGITAL',
            price: 100000n,
          },
        }),
      ),
    );
    const order = await prisma.order.create({
      data: {
        id: orderId,
        customerId: customer.id,
        status: 'PENDING',
        totalAmount: 100000n * BigInt(itemCount),
        idempotencyKey: randomUUID(),
        requestHash: 'c'.repeat(64),
        orderItems: {
          create: products.map((product) => ({
            productId: product.id,
            productType: product.type,
            quantity: 1,
            unitPrice: product.price,
            totalAmount: product.price,
          })),
        },
      },
      include: { orderItems: true },
    });
    const payment = await prisma.payment.create({
      data: { orderId: order.id, amount: order.totalAmount, status: 'PENDING', reference },
    });
    cleanup.push(async () => {
      await prisma.outboxEvent.deleteMany({ where: { aggregateId: { in: order.orderItems.map((item) => item.id) } } });
      await prisma.orderEvent.deleteMany({ where: { orderId: order.id } });
      await prisma.orderItem.deleteMany({ where: { orderId: order.id } });
      await prisma.payment.deleteMany({ where: { id: payment.id } });
      await prisma.order.deleteMany({ where: { id: order.id } });
      await prisma.product.deleteMany({ where: { id: { in: products.map((product) => product.id) } } });
      await prisma.customer.deleteMany({ where: { id: customer.id } });
    });
    return { order, payment };
  }
});
