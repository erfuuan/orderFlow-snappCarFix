import { randomUUID } from 'node:crypto';
import { ConfigModule } from '@nestjs/config';
import { Test, type TestingModule } from '@nestjs/testing';
import configuration from '../src/config/configuration.js';
import { ENV_FILE, validateEnv } from '../src/config/env.validation.js';
import { DatabaseModule } from '../src/database/database.module.js';
import { PrismaService } from '../src/database/prisma.service.js';
import { OutboxService } from '../src/infrastructure/outbox/services/outbox.service.js';
import { RedisModule } from '../src/infrastructure/redis/redis.module.js';
import { DigitalService } from '../src/modules/digital/digital.service.js';
import { DigitalWorkerService } from '../src/modules/digital/digital-worker.service.js';
import { SUBSCRIPTION_FULFILLMENT_CONSUMER_NAME } from '../src/modules/fulfillment/fulfillment.constants.js';
import { FulfillmentService } from '../src/modules/fulfillment/fulfillment.service.js';
import { OrderEventsService } from '../src/modules/order-events/order-events.service.js';
import { OrderFinalizationService } from '../src/modules/orders/order-finalization.service.js';
import { SubscriptionWorkerService } from '../src/modules/subscriptions/subscription-worker.service.js';
import { SubscriptionsService } from '../src/modules/subscriptions/subscriptions.service.js';

const LEASE_MS = 30_000;
const DAY_MS = 24 * 60 * 60 * 1000;

function requireFirst<T>(rows: T[], label: string): T {
  const row = rows[0];
  if (row === undefined) throw new Error(`Missing ${label}`);
  return row;
}

describe('Subscription fulfillment PostgreSQL processing (e2e)', () => {
  let moduleRef: TestingModule;
  let prisma: PrismaService;
  let fulfillment: FulfillmentService;
  let worker: SubscriptionWorkerService;
  let digitalWorker: DigitalWorkerService;
  let subscriptions: SubscriptionsService;
  const cleanup: Array<() => Promise<void>> = [];

  beforeAll(async () => {
    moduleRef = await Test.createTestingModule({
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
      providers: [
        OutboxService,
        OrderEventsService,
        OrderFinalizationService,
        FulfillmentService,
        DigitalService,
        DigitalWorkerService,
        SubscriptionsService,
        SubscriptionWorkerService,
      ],
    })
      .setLogger({ log() {}, error() {}, warn() {} })
      .compile();
    await moduleRef.init();
    prisma = moduleRef.get(PrismaService);
    fulfillment = moduleRef.get(FulfillmentService);
    worker = moduleRef.get(SubscriptionWorkerService);
    digitalWorker = moduleRef.get(DigitalWorkerService);
    subscriptions = moduleRef.get(SubscriptionsService);
  });

  afterEach(async () => {
    while (cleanup.length > 0) {
      await cleanup.pop()?.();
    }
  });

  afterAll(async () => {
    await moduleRef?.close();
  });

  async function createPaidOrders(count: number, durationDays = 30, customerId?: string, productId?: string) {
    const customer =
      customerId
        ? await prisma.customer.findUniqueOrThrow({ where: { id: customerId } })
        : await prisma.customer.create({
            data: { firstName: 'تحقق', lastName: 'اشتراک' },
          });
    const product = productId
      ? await prisma.product.findUniqueOrThrow({ where: { id: productId } })
      : await prisma.product.create({
          data: {
            name: `اشتراک ${randomUUID()}`,
            type: 'SUBSCRIPTION',
            price: 100000n,
            subscriptionDurationDays: durationDays,
          },
        });
    const created: Array<{
      order: { id: string };
      payment: { id: string };
      item: { id: string };
    }> = [];
    for (let index = 0; index < count; index += 1) {
      const order = await prisma.order.create({
        data: {
          customerId: customer.id,
          status: 'PAID',
          totalAmount: 100000n,
          idempotencyKey: randomUUID(),
          requestHash: 'c'.repeat(64),
          orderItems: {
            create: [
              {
                productId: product.id,
                productType: 'SUBSCRIPTION',
                quantity: 1,
                unitPrice: 100000n,
                totalAmount: 100000n,
                subscriptionDurationDays: durationDays,
                status: 'PENDING',
                maxAttempts: 3,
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
          status: 'SUCCEEDED',
          reference: `pay_${order.id}`,
          paidAt: new Date(),
        },
      });
      created.push({ order, payment, item: requireFirst(order.orderItems, 'order item') });
    }
    cleanup.push(async () => {
      const itemIds = created.map((row) => row.item.id);
      const orderIds = created.map((row) => row.order.id);
      await prisma.subscriptionActivation.deleteMany({ where: { orderItemId: { in: itemIds } } });
      if (!customerId && !productId) {
        await prisma.subscription.deleteMany({ where: { customerId: customer.id, productId: product.id } });
      }
      await prisma.outboxEvent.deleteMany({ where: { aggregateId: { in: itemIds } } });
      await prisma.orderEvent.deleteMany({ where: { orderId: { in: orderIds } } });
      await prisma.orderItem.deleteMany({ where: { orderId: { in: orderIds } } });
      await prisma.payment.deleteMany({ where: { orderId: { in: orderIds } } });
      await prisma.order.deleteMany({ where: { id: { in: orderIds } } });
      if (!productId) await prisma.product.deleteMany({ where: { id: product.id } });
      if (!customerId) await prisma.customer.deleteMany({ where: { id: customer.id } });
    });
    return { customer, product, orders: created };
  }

  function envelope(orderId: string, orderItemId: string, messageId = randomUUID(), expectedAttempts = 0) {
    return {
      messageId,
      eventType: 'SUBSCRIPTION_FULFILLMENT_REQUESTED' as const,
      version: 1,
      correlationId: orderId,
      occurredAt: new Date().toISOString(),
      payload: { orderId, orderItemId, expectedAttempts },
    };
  }

  it('activates a new subscription from the purchased duration snapshot', async () => {
    const { customer, product, orders } = await createPaidOrders(1, 30);
    const { order, item } = requireFirst(orders, 'order');
    await prisma.product.update({ where: { id: product.id }, data: { subscriptionDurationDays: 90 } });
    await expect(worker.processRequested(envelope(order.id, item.id))).resolves.toEqual({ action: 'ack' });

    const subscription = await prisma.subscription.findUniqueOrThrow({
      where: { customerId_productId: { customerId: customer.id, productId: product.id } },
    });
    const activation = await prisma.subscriptionActivation.findUniqueOrThrow({ where: { orderItemId: item.id } });
    expect(activation.durationDays).toBe(30);
    expect(activation.previousExpiresAt).toBeNull();
    expect(subscription.expiresAt.getTime() - subscription.startsAt.getTime()).toBe(30 * DAY_MS);
    expect((await prisma.orderItem.findUniqueOrThrow({ where: { id: item.id } })).status).toBe('COMPLETED');
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe('COMPLETED');
    expect((await prisma.payment.findUniqueOrThrow({ where: { orderId: order.id } })).status).toBe('SUCCEEDED');
  });

  it('extends an active subscription from the locked expiration', async () => {
    const first = await createPaidOrders(1, 30);
    await worker.processRequested(envelope(requireFirst(first.orders, 'order').order.id, requireFirst(first.orders, 'order').item.id));
    const original = await prisma.subscription.findUniqueOrThrow({
      where: { customerId_productId: { customerId: first.customer.id, productId: first.product.id } },
    });
    await prisma.$executeRaw`
      UPDATE subscriptions
      SET expires_at = NOW() + INTERVAL '10 days', starts_at = NOW() - INTERVAL '20 days'
      WHERE id = ${original.id}::uuid
    `;
    const before = await prisma.subscription.findUniqueOrThrow({ where: { id: original.id } });
    const second = await createPaidOrders(1, 30, first.customer.id, first.product.id);
    await worker.processRequested(envelope(requireFirst(second.orders, 'order').order.id, requireFirst(second.orders, 'order').item.id));
    const after = await prisma.subscription.findUniqueOrThrow({ where: { id: original.id } });
    expect(after.id).toBe(original.id);
    expect(after.startsAt.getTime()).toBe(before.startsAt.getTime());
    expect(after.expiresAt.getTime() - before.expiresAt.getTime()).toBe(30 * DAY_MS);
    expect(await prisma.subscriptionActivation.count({ where: { subscriptionId: original.id } })).toBe(2);
  });

  it('reactivates an expired subscription from the current database time', async () => {
    const first = await createPaidOrders(1, 30);
    await worker.processRequested(envelope(requireFirst(first.orders, 'order').order.id, requireFirst(first.orders, 'order').item.id));
    const original = await prisma.subscription.findUniqueOrThrow({
      where: { customerId_productId: { customerId: first.customer.id, productId: first.product.id } },
    });
    await prisma.$executeRaw`
      UPDATE subscriptions
      SET status = 'EXPIRED'::subscription_status,
          starts_at = NOW() - INTERVAL '40 days',
          expires_at = NOW() - INTERVAL '10 days'
      WHERE id = ${original.id}::uuid
    `;
    const expired = await prisma.subscription.findUniqueOrThrow({ where: { id: original.id } });
    const second = await createPaidOrders(1, 30, first.customer.id, first.product.id);
    const before = await prisma.$queryRaw<Array<{ now: Date }>>`SELECT NOW() AS now`;
    await worker.processRequested(envelope(requireFirst(second.orders, 'order').order.id, requireFirst(second.orders, 'order').item.id));
    const after = await prisma.subscription.findUniqueOrThrow({ where: { id: original.id } });
    const activation = await prisma.subscriptionActivation.findUniqueOrThrow({
      where: { orderItemId: requireFirst(second.orders, 'order').item.id },
    });
    expect(after.status).toBe('ACTIVE');
    expect(after.startsAt.getTime()).toBeGreaterThanOrEqual(requireFirst(before, 'database clock').now.getTime() - 1000);
    expect(after.expiresAt.getTime() - after.startsAt.getTime()).toBe(30 * DAY_MS);
    expect(activation.previousExpiresAt?.getTime()).toBe(expired.expiresAt.getTime());
  });

  it('reactivates a cancelled subscription from now without carrying unused validity', async () => {
    const first = await createPaidOrders(1, 30);
    await worker.processRequested(envelope(requireFirst(first.orders, 'order').order.id, requireFirst(first.orders, 'order').item.id));
    const original = await prisma.subscription.findUniqueOrThrow({
      where: { customerId_productId: { customerId: first.customer.id, productId: first.product.id } },
    });
    await prisma.subscription.update({
      where: { id: original.id },
      data: { status: 'CANCELLED' },
    });
    const cancelled = await prisma.subscription.findUniqueOrThrow({ where: { id: original.id } });
    const second = await createPaidOrders(1, 7, first.customer.id, first.product.id);
    await worker.processRequested(envelope(requireFirst(second.orders, 'order').order.id, requireFirst(second.orders, 'order').item.id));
    const after = await prisma.subscription.findUniqueOrThrow({ where: { id: original.id } });
    expect(after.status).toBe('ACTIVE');
    expect(after.expiresAt.getTime()).toBeLessThan(cancelled.expiresAt.getTime() + 7 * DAY_MS);
    expect(after.expiresAt.getTime() - after.startsAt.getTime()).toBe(7 * DAY_MS);
  });

  it('creates one subscription and applies every concurrent initial purchase', { timeout: 40_000 }, async () => {
    const { customer, product, orders } = await createPaidOrders(20, 30);
    await Promise.all(orders.map((row) => worker.processRequested(envelope(row.order.id, row.item.id))));
    const rows = await prisma.subscription.findMany({
      where: { customerId: customer.id, productId: product.id },
    });
    expect(rows).toHaveLength(1);
    expect(await prisma.subscriptionActivation.count({ where: { subscriptionId: requireFirst(rows, 'subscription').id } })).toBe(20);
    expect(requireFirst(rows, 'subscription').expiresAt.getTime() - requireFirst(rows, 'subscription').startsAt.getTime()).toBe(600 * DAY_MS);
    expect(
      await prisma.orderItem.count({
        where: { id: { in: orders.map((row) => row.item.id) }, status: 'COMPLETED' },
      }),
    ).toBe(20);
  });

  it('applies concurrent extensions exactly once', { timeout: 40_000 }, async () => {
    const first = await createPaidOrders(1, 10);
    await worker.processRequested(envelope(requireFirst(first.orders, 'order').order.id, requireFirst(first.orders, 'order').item.id));
    const original = await prisma.subscription.findUniqueOrThrow({
      where: { customerId_productId: { customerId: first.customer.id, productId: first.product.id } },
    });
    const extras = await createPaidOrders(20, 30, first.customer.id, first.product.id);
    await Promise.all(extras.orders.map((row) => worker.processRequested(envelope(row.order.id, row.item.id))));
    const after = await prisma.subscription.findUniqueOrThrow({ where: { id: original.id } });
    expect(after.expiresAt.getTime() - original.expiresAt.getTime()).toBe(600 * DAY_MS);
    expect(await prisma.subscriptionActivation.count({ where: { subscriptionId: original.id } })).toBe(21);
  });

  it('does not extend twice for duplicate or competing message identities', async () => {
    const { customer, product, orders } = await createPaidOrders(1, 30);
    const { order, item } = requireFirst(orders, 'order');
    const message = envelope(order.id, item.id);
    await worker.processRequested(message);
    await worker.processRequested(message);
    await Promise.all([
      worker.processRequested(envelope(order.id, item.id)),
      worker.processRequested(envelope(order.id, item.id)),
    ]);
    expect(await prisma.subscriptionActivation.count({ where: { orderItemId: item.id } })).toBe(1);
    expect(await prisma.orderEvent.count({ where: { orderItemId: item.id, eventType: 'ITEM_COMPLETED' } })).toBe(1);
    expect(await prisma.orderEvent.count({ where: { orderId: order.id, eventType: 'ORDER_COMPLETED' } })).toBe(1);
    const subscription = await prisma.subscription.findUniqueOrThrow({
      where: { customerId_productId: { customerId: customer.id, productId: product.id } },
    });
    expect(subscription.expiresAt.getTime() - subscription.startsAt.getTime()).toBe(30 * DAY_MS);
  });

  it('rolls back subscription changes when item completion loses ownership', async () => {
    const { customer, product, orders } = await createPaidOrders(1, 30);
    const { order, item } = requireFirst(orders, 'order');
    const claim = await fulfillment.claimItem({
      orderId: order.id,
      orderItemId: item.id,
      expectedProductType: 'SUBSCRIPTION',
      consumerName: SUBSCRIPTION_FULFILLMENT_CONSUMER_NAME,
      leaseDurationMs: LEASE_MS,
      correlationId: order.id,
      expectedAttempts: 0,
    });
    expect(claim.kind).toBe('claimed');
    if (claim.kind !== 'claimed') return;
    await expect(
      prisma.$transaction(async (tx) => {
        await subscriptions.applyPurchase(tx, {
          orderId: order.id,
          orderItemId: item.id,
          processingToken: claim.claimed.processingToken,
        });
        const completed = await fulfillment.completeOwnedItem(tx, {
          orderId: order.id,
          orderItemId: item.id,
          processingToken: randomUUID(),
          consumerName: SUBSCRIPTION_FULFILLMENT_CONSUMER_NAME,
          correlationId: order.id,
        });
        if (completed !== 'finalized') throw new Error('ownership lost');
      }),
    ).rejects.toThrow(/ownership lost/);
    expect(await prisma.subscription.count({ where: { customerId: customer.id, productId: product.id } })).toBe(0);
    expect(await prisma.subscriptionActivation.count({ where: { orderItemId: item.id } })).toBe(0);
  });

  it('prevents a stale worker from extending a subscription after lease recovery', async () => {
    const { customer, product, orders } = await createPaidOrders(1, 30);
    const { order, item } = requireFirst(orders, 'order');
    const first = await fulfillment.claimItem({
      orderId: order.id,
      orderItemId: item.id,
      expectedProductType: 'SUBSCRIPTION',
      consumerName: SUBSCRIPTION_FULFILLMENT_CONSUMER_NAME,
      leaseDurationMs: LEASE_MS,
      correlationId: order.id,
      expectedAttempts: 0,
    });
    expect(first.kind).toBe('claimed');
    if (first.kind !== 'claimed') return;
    await prisma.$executeRaw`
      UPDATE order_items SET processing_expires_at = NOW() - INTERVAL '1 second' WHERE id = ${item.id}::uuid
    `;
    await expect(fulfillment.recoverExpiredFulfillmentItem(order.id, item.id, order.id)).resolves.toBe('recovered');
    await prisma.$executeRaw`
      UPDATE order_items SET status = 'PENDING'::order_item_status, next_retry_at = NULL WHERE id = ${item.id}::uuid
    `;
    const second = await fulfillment.claimItem({
      orderId: order.id,
      orderItemId: item.id,
      expectedProductType: 'SUBSCRIPTION',
      consumerName: SUBSCRIPTION_FULFILLMENT_CONSUMER_NAME,
      leaseDurationMs: LEASE_MS,
      correlationId: order.id,
      expectedAttempts: 1,
    });
    expect(second.kind).toBe('claimed');
    if (second.kind !== 'claimed') return;
    await expect(
      prisma.$transaction(async (tx) => {
        await subscriptions.applyPurchase(tx, {
          orderId: order.id,
          orderItemId: item.id,
          processingToken: first.claimed.processingToken,
        });
      }),
    ).rejects.toThrow(/ownership/i);
    expect(await prisma.subscription.count({ where: { customerId: customer.id, productId: product.id } })).toBe(0);

    await prisma.$transaction(async (tx) => {
      await subscriptions.applyPurchase(tx, {
        orderId: order.id,
        orderItemId: item.id,
        processingToken: second.claimed.processingToken,
      });
      const completed = await fulfillment.completeOwnedItem(tx, {
        orderId: order.id,
        orderItemId: item.id,
        processingToken: second.claimed.processingToken,
        consumerName: SUBSCRIPTION_FULFILLMENT_CONSUMER_NAME,
        correlationId: order.id,
      });
      expect(completed).toBe('finalized');
    });
  });

  it('completes digital and subscription items concurrently and leaves physical pending', async () => {
    const customer = await prisma.customer.create({
      data: { firstName: 'سفارش', lastName: 'ترکیبی' },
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
        customerId: customer.id,
        status: 'PAID',
        totalAmount: 300000n,
        idempotencyKey: randomUUID(),
        requestHash: 'd'.repeat(64),
        orderItems: {
          create: products.map((product) => ({
            productId: product.id,
            productType: product.type,
            quantity: 1,
            unitPrice: product.price,
            totalAmount: product.price,
            subscriptionDurationDays: product.subscriptionDurationDays,
            status: 'PENDING',
            maxAttempts: 3,
          })),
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
    cleanup.push(async () => {
      const itemIds = order.orderItems.map((item) => item.id);
      await prisma.digitalEntitlement.deleteMany({ where: { orderItemId: { in: itemIds } } });
      await prisma.subscriptionActivation.deleteMany({ where: { orderItemId: { in: itemIds } } });
      await prisma.subscription.deleteMany({ where: { customerId: customer.id } });
      await prisma.orderEvent.deleteMany({ where: { orderId: order.id } });
      await prisma.orderItem.deleteMany({ where: { orderId: order.id } });
      await prisma.payment.deleteMany({ where: { orderId: order.id } });
      await prisma.order.deleteMany({ where: { id: order.id } });
      await prisma.product.deleteMany({ where: { id: { in: products.map((product) => product.id) } } });
      await prisma.customer.deleteMany({ where: { id: customer.id } });
    });

    const digitalItem = order.orderItems.find((item) => item.productType === 'DIGITAL')!;
    const subscriptionItem = order.orderItems.find((item) => item.productType === 'SUBSCRIPTION')!;
    await Promise.all([
      digitalWorker.processRequested({
        messageId: randomUUID(),
        eventType: 'DIGITAL_FULFILLMENT_REQUESTED',
        version: 1,
        correlationId: order.id,
        occurredAt: new Date().toISOString(),
        payload: { orderId: order.id, orderItemId: digitalItem.id, expectedAttempts: 0 },
      }),
      worker.processRequested(envelope(order.id, subscriptionItem.id)),
    ]);
    const persisted = await prisma.order.findUniqueOrThrow({
      where: { id: order.id },
      include: { orderItems: true, payment: true },
    });
    expect(persisted.orderItems.find((item) => item.productType === 'DIGITAL')?.status).toBe('COMPLETED');
    expect(persisted.orderItems.find((item) => item.productType === 'SUBSCRIPTION')?.status).toBe('COMPLETED');
    expect(persisted.orderItems.find((item) => item.productType === 'PHYSICAL')?.status).toBe('PENDING');
    expect(persisted.status).toBe('PROCESSING');
    expect(persisted.payment?.status).toBe('SUCCEEDED');
  });

  it('finalizes a digital and subscription order exactly once', async () => {
    const customer = await prisma.customer.create({
      data: { firstName: 'دیجیتال', lastName: 'و اشتراک' },
    });
    const products = await Promise.all(
      (['DIGITAL', 'SUBSCRIPTION'] as const).map((type) =>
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
        customerId: customer.id,
        status: 'PAID',
        totalAmount: 200000n,
        idempotencyKey: randomUUID(),
        requestHash: 'e'.repeat(64),
        orderItems: {
          create: products.map((product) => ({
            productId: product.id,
            productType: product.type,
            quantity: 1,
            unitPrice: product.price,
            totalAmount: product.price,
            subscriptionDurationDays: product.subscriptionDurationDays,
            status: 'PENDING',
            maxAttempts: 3,
          })),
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
    cleanup.push(async () => {
      const itemIds = order.orderItems.map((item) => item.id);
      await prisma.digitalEntitlement.deleteMany({ where: { orderItemId: { in: itemIds } } });
      await prisma.subscriptionActivation.deleteMany({ where: { orderItemId: { in: itemIds } } });
      await prisma.subscription.deleteMany({ where: { customerId: customer.id } });
      await prisma.orderEvent.deleteMany({ where: { orderId: order.id } });
      await prisma.orderItem.deleteMany({ where: { orderId: order.id } });
      await prisma.payment.deleteMany({ where: { orderId: order.id } });
      await prisma.order.deleteMany({ where: { id: order.id } });
      await prisma.product.deleteMany({ where: { id: { in: products.map((product) => product.id) } } });
      await prisma.customer.deleteMany({ where: { id: customer.id } });
    });
    const digitalItem = order.orderItems.find((item) => item.productType === 'DIGITAL')!;
    const subscriptionItem = order.orderItems.find((item) => item.productType === 'SUBSCRIPTION')!;
    await Promise.all([
      digitalWorker.processRequested({
        messageId: randomUUID(),
        eventType: 'DIGITAL_FULFILLMENT_REQUESTED',
        version: 1,
        correlationId: order.id,
        occurredAt: new Date().toISOString(),
        payload: { orderId: order.id, orderItemId: digitalItem.id, expectedAttempts: 0 },
      }),
      worker.processRequested(envelope(order.id, subscriptionItem.id)),
    ]);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe('COMPLETED');
    expect(await prisma.digitalEntitlement.count({ where: { orderItemId: digitalItem.id } })).toBe(1);
    expect(await prisma.subscriptionActivation.count({ where: { orderItemId: subscriptionItem.id } })).toBe(1);
    expect(await prisma.orderEvent.count({ where: { orderId: order.id, eventType: 'ORDER_COMPLETED' } })).toBe(1);
  });

  it('dispatches a due subscription retry with the matching generation', async () => {
    const { orders } = await createPaidOrders(1, 30);
    const { order, item } = requireFirst(orders, 'order');
    const claim = await fulfillment.claimItem({
      orderId: order.id,
      orderItemId: item.id,
      expectedProductType: 'SUBSCRIPTION',
      consumerName: SUBSCRIPTION_FULFILLMENT_CONSUMER_NAME,
      leaseDurationMs: LEASE_MS,
      correlationId: order.id,
      expectedAttempts: 0,
    });
    expect(claim.kind).toBe('claimed');
    if (claim.kind !== 'claimed') return;
    await prisma.$transaction((tx) =>
      fulfillment.scheduleOwnedRetry(tx, {
        orderId: order.id,
        orderItemId: item.id,
        processingToken: claim.claimed.processingToken,
        reason: 'controlled retry',
        retryDelayMs: 1,
        consumerName: SUBSCRIPTION_FULFILLMENT_CONSUMER_NAME,
        correlationId: order.id,
      }),
    );
    await prisma.$executeRaw`
      UPDATE order_items SET next_retry_at = NOW() - INTERVAL '1 second' WHERE id = ${item.id}::uuid
    `;
    const dispatched = await Promise.all([
      fulfillment.dispatchDueFulfillmentRetry(order.id, item.id, order.id),
      fulfillment.dispatchDueFulfillmentRetry(order.id, item.id, order.id),
    ]);
    expect(dispatched.filter((result) => result === 'dispatched')).toHaveLength(1);
    const event = await prisma.outboxEvent.findFirstOrThrow({
      where: { aggregateId: item.id, eventType: 'SUBSCRIPTION_FULFILLMENT_REQUESTED' },
    });
    expect(event.payload).toMatchObject({ orderId: order.id, orderItemId: item.id, expectedAttempts: 1 });
    const stale = await fulfillment.claimItem({
      orderId: order.id,
      orderItemId: item.id,
      expectedProductType: 'SUBSCRIPTION',
      consumerName: SUBSCRIPTION_FULFILLMENT_CONSUMER_NAME,
      leaseDurationMs: LEASE_MS,
      correlationId: order.id,
      expectedAttempts: 0,
    });
    expect(stale.kind).toBe('stale-generation');
  });
});
