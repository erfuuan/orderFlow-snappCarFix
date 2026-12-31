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
import { DIGITAL_FULFILLMENT_CONSUMER_NAME } from '../src/modules/fulfillment/fulfillment.constants.js';
import { FulfillmentService } from '../src/modules/fulfillment/fulfillment.service.js';
import { OrderEventsService } from '../src/modules/order-events/order-events.service.js';
import { OrderFinalizationService } from '../src/modules/orders/order-finalization.service.js';

const LEASE_MS = 30_000;

describe('Digital fulfillment PostgreSQL processing (e2e)', () => {
  let moduleRef: TestingModule;
  let prisma: PrismaService;
  let fulfillment: FulfillmentService;
  let worker: DigitalWorkerService;
  let digital: DigitalService;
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
      ],
    })
      .setLogger({ log() {}, error() {}, warn() {} })
      .compile();
    await moduleRef.init();
    prisma = moduleRef.get(PrismaService);
    fulfillment = moduleRef.get(FulfillmentService);
    worker = moduleRef.get(DigitalWorkerService);
    digital = moduleRef.get(DigitalService);
  });

  afterEach(async () => {
    while (cleanup.length > 0) {
      await cleanup.pop()?.();
    }
  });

  afterAll(async () => {
    await moduleRef?.close();
  });

  async function createPaidOrder(types: Array<'DIGITAL' | 'SUBSCRIPTION' | 'PHYSICAL'> = ['DIGITAL']) {
    const customer = await prisma.customer.create({
      data: { firstName: 'تحقق', lastName: 'دیجیتال' },
    });
    const products = await Promise.all(
      types.map((type, index) =>
        prisma.product.create({
          data: {
            name: `محصول ${index} ${randomUUID()}`,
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
        totalAmount: 100000n * BigInt(types.length),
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
            status: 'PENDING',
            maxAttempts: 3,
          })),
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
    cleanup.push(async () => {
      await prisma.digitalEntitlement.deleteMany({
        where: { orderItemId: { in: order.orderItems.map((item) => item.id) } },
      });
      await prisma.processedMessage.deleteMany({
        where: { consumerName: DIGITAL_FULFILLMENT_CONSUMER_NAME },
      });
      await prisma.outboxEvent.deleteMany({
        where: { aggregateId: { in: order.orderItems.map((item) => item.id) } },
      });
      await prisma.orderEvent.deleteMany({ where: { orderId: order.id } });
      await prisma.orderItem.deleteMany({ where: { orderId: order.id } });
      await prisma.payment.deleteMany({ where: { id: payment.id } });
      await prisma.order.deleteMany({ where: { id: order.id } });
      await prisma.product.deleteMany({ where: { id: { in: products.map((product) => product.id) } } });
      await prisma.customer.deleteMany({ where: { id: customer.id } });
    });
    return { customer, order, payment, products, items: order.orderItems };
  }

  function envelope(orderId: string, orderItemId: string, messageId = randomUUID()) {
    return {
      messageId,
      eventType: 'DIGITAL_FULFILLMENT_REQUESTED' as const,
      version: 1,
      correlationId: orderId,
      occurredAt: new Date().toISOString(),
      payload: { orderId, orderItemId },
    };
  }

  it('allows only one concurrent claim for a pending digital item', async () => {
    const { order, items } = await createPaidOrder();
    const item = items[0];
    expect(item).toBeDefined();
    if (!item) return;
    const results = await Promise.all(
      Array.from({ length: 20 }, () =>
        fulfillment.claimItem({
          orderId: order.id,
          orderItemId: item.id,
          expectedProductType: 'DIGITAL',
          consumerName: DIGITAL_FULFILLMENT_CONSUMER_NAME,
          leaseDurationMs: LEASE_MS,
          correlationId: order.id,
          expectedAttempts: 0,
        }),
      ),
    );
    expect(results.filter((result) => result.kind === 'claimed')).toHaveLength(1);
    const persisted = await prisma.orderItem.findUniqueOrThrow({ where: { id: item.id } });
    expect(persisted.status).toBe('PROCESSING');
    expect(persisted.attempts).toBe(1);
    expect(persisted.processingToken).toBeTruthy();
  });

  it('creates one entitlement for duplicate deliveries of the same message', async () => {
    const { order, items } = await createPaidOrder();
    const item = items[0];
    expect(item).toBeDefined();
    if (!item) return;
    const message = envelope(order.id, item.id);
    await expect(worker.processRequested(message)).resolves.toEqual({ action: 'ack' });
    await expect(worker.processRequested(message)).resolves.toEqual({ action: 'ack' });

    expect(await prisma.digitalEntitlement.count({ where: { orderItemId: item.id } })).toBe(1);
    expect(await prisma.orderEvent.count({ where: { orderItemId: item.id, eventType: 'ITEM_COMPLETED' } })).toBe(1);
    expect(
      await prisma.processedMessage.count({
        where: { consumerName: DIGITAL_FULFILLMENT_CONSUMER_NAME, messageId: message.messageId },
      }),
    ).toBe(1);
    expect(await prisma.orderEvent.count({ where: { orderId: order.id, eventType: 'ORDER_COMPLETED' } })).toBe(1);
  });

  it('creates one entitlement when different messages race for the same item', async () => {
    const { order, items } = await createPaidOrder();
    const item = items[0];
    expect(item).toBeDefined();
    if (!item) return;
    const results = await Promise.all([
      worker.processRequested(envelope(order.id, item.id)),
      worker.processRequested(envelope(order.id, item.id)),
    ]);
    expect(results.every((result) => result.action === 'ack')).toBe(true);
    expect(await prisma.digitalEntitlement.count({ where: { orderItemId: item.id } })).toBe(1);
    expect((await prisma.orderItem.findUniqueOrThrow({ where: { id: item.id } })).status).toBe('COMPLETED');
  });

  it('rolls back entitlement creation when completion loses ownership', async () => {
    const { order, items } = await createPaidOrder();
    const item = items[0];
    expect(item).toBeDefined();
    if (!item) return;
    const claim = await fulfillment.claimItem({
      orderId: order.id,
      orderItemId: item.id,
      expectedProductType: 'DIGITAL',
      consumerName: DIGITAL_FULFILLMENT_CONSUMER_NAME,
      leaseDurationMs: LEASE_MS,
      correlationId: order.id,
      expectedAttempts: 0,
    });
    expect(claim.kind).toBe('claimed');
    if (claim.kind !== 'claimed') return;

    await expect(
      prisma.$transaction(async (tx) => {
        await digital.createEntitlement(tx, { orderId: order.id, orderItemId: item.id });
        const completed = await fulfillment.completeOwnedItem(tx, {
          orderId: order.id,
          orderItemId: item.id,
          processingToken: randomUUID(),
          consumerName: DIGITAL_FULFILLMENT_CONSUMER_NAME,
          correlationId: order.id,
        });
        if (completed !== 'finalized') throw new Error('ownership lost');
      }),
    ).rejects.toThrow(/ownership lost/);

    expect(await prisma.digitalEntitlement.count({ where: { orderItemId: item.id } })).toBe(0);
    expect((await prisma.orderItem.findUniqueOrThrow({ where: { id: item.id } })).status).toBe('PROCESSING');
  });

  it('prevents a stale worker from completing after lease recovery', async () => {
    const { order, items } = await createPaidOrder();
    const item = items[0];
    expect(item).toBeDefined();
    if (!item) return;
    const first = await fulfillment.claimItem({
      orderId: order.id,
      orderItemId: item.id,
      expectedProductType: 'DIGITAL',
      consumerName: DIGITAL_FULFILLMENT_CONSUMER_NAME,
      leaseDurationMs: LEASE_MS,
      correlationId: order.id,
      expectedAttempts: 0,
    });
    expect(first.kind).toBe('claimed');
    if (first.kind !== 'claimed') return;

    await prisma.$executeRaw`
      UPDATE order_items
      SET processing_expires_at = NOW() - INTERVAL '1 second'
      WHERE id = ${item.id}::uuid
    `;
    await expect(fulfillment.recoverExpiredDigitalItem(order.id, item.id, order.id)).resolves.toBe('recovered');
    await prisma.$executeRaw`
      UPDATE order_items
      SET status = 'PENDING'::order_item_status, next_retry_at = NULL
      WHERE id = ${item.id}::uuid
    `;
    const second = await fulfillment.claimItem({
      orderId: order.id,
      orderItemId: item.id,
      expectedProductType: 'DIGITAL',
      consumerName: DIGITAL_FULFILLMENT_CONSUMER_NAME,
      leaseDurationMs: LEASE_MS,
      correlationId: order.id,
      expectedAttempts: 1,
    });
    expect(second.kind).toBe('claimed');
    if (second.kind !== 'claimed') return;

    await expect(
      prisma.$transaction(async (tx) => {
        await digital.createEntitlement(tx, { orderId: order.id, orderItemId: item.id });
        const completed = await fulfillment.completeOwnedItem(tx, {
          orderId: order.id,
          orderItemId: item.id,
          processingToken: first.claimed.processingToken,
          consumerName: DIGITAL_FULFILLMENT_CONSUMER_NAME,
          correlationId: order.id,
        });
        if (completed !== 'finalized') throw new Error('stale worker blocked');
      }),
    ).rejects.toThrow(/stale worker blocked/);
    expect(await prisma.digitalEntitlement.count({ where: { orderItemId: item.id } })).toBe(0);
    expect((await prisma.orderItem.findUniqueOrThrow({ where: { id: item.id } })).processingToken).toBe(
      second.claimed.processingToken,
    );

    await prisma.$transaction(async (tx) => {
      await digital.createEntitlement(tx, { orderId: order.id, orderItemId: item.id });
      const completed = await fulfillment.completeOwnedItem(tx, {
        orderId: order.id,
        orderItemId: item.id,
        processingToken: second.claimed.processingToken,
        consumerName: DIGITAL_FULFILLMENT_CONSUMER_NAME,
        correlationId: order.id,
      });
      expect(completed).toBe('finalized');
    });
    expect((await prisma.orderItem.findUniqueOrThrow({ where: { id: item.id } })).status).toBe('COMPLETED');
  });

  it('finalizes a multi-item digital order concurrently', async () => {
    const { order, items } = await createPaidOrder(['DIGITAL', 'DIGITAL']);
    await Promise.all(items.map((item) => worker.processRequested(envelope(order.id, item.id))));
    const persisted = await prisma.order.findUniqueOrThrow({
      where: { id: order.id },
      include: { orderItems: true },
    });
    expect(persisted.status).toBe('COMPLETED');
    expect(persisted.orderItems.every((item) => item.status === 'COMPLETED')).toBe(true);
    expect(await prisma.digitalEntitlement.count({ where: { orderItemId: { in: items.map((item) => item.id) } } })).toBe(2);
    expect(await prisma.orderEvent.count({ where: { orderId: order.id, eventType: 'ORDER_COMPLETED' } })).toBe(1);
  });

  it('completes only the digital item in a mixed order', async () => {
    const { order, items, payment } = await createPaidOrder(['DIGITAL', 'SUBSCRIPTION', 'PHYSICAL']);
    const digitalItem = items.find((item) => item.productType === 'DIGITAL');
    expect(digitalItem).toBeDefined();
    if (!digitalItem) return;
    await worker.processRequested(envelope(order.id, digitalItem.id));
    const persisted = await prisma.order.findUniqueOrThrow({
      where: { id: order.id },
      include: { orderItems: true, payment: true },
    });
    expect(persisted.status).toBe('PROCESSING');
    expect(persisted.payment?.status).toBe('SUCCEEDED');
    expect(persisted.orderItems.find((item) => item.productType === 'DIGITAL')?.status).toBe('COMPLETED');
    expect(persisted.orderItems.find((item) => item.productType === 'SUBSCRIPTION')?.status).toBe('PENDING');
    expect(persisted.orderItems.find((item) => item.productType === 'PHYSICAL')?.status).toBe('PENDING');
    expect(payment.status).toBe('SUCCEEDED');
  });

  it('marks a mixed terminal order as partially failed without revoking entitlements', async () => {
    const { order, items } = await createPaidOrder(['DIGITAL', 'DIGITAL']);
    const first = items[0];
    const second = items[1];
    expect(first).toBeDefined();
    expect(second).toBeDefined();
    if (!first || !second) return;
    await worker.processRequested(envelope(order.id, first.id));
    await prisma.orderItem.update({
      where: { id: second.id },
      data: { status: 'FAILED', failureReason: 'isolated failure', nextRetryAt: null },
    });
    await prisma.$transaction((tx) =>
      moduleRef.get(OrderFinalizationService).finalizeLockedOrder(tx, order.id, order.id),
    );
    const persisted = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(persisted.status).toBe('PARTIALLY_FAILED');
    expect(await prisma.digitalEntitlement.count({ where: { orderItemId: first.id, status: 'ACTIVE' } })).toBe(1);
    expect((await prisma.payment.findUniqueOrThrow({ where: { orderId: order.id } })).status).toBe('SUCCEEDED');
  });

  it('dispatches a due retry once and ignores a stale delayed claim while retry is pending', async () => {
    const { order, items } = await createPaidOrder();
    const item = items[0];
    expect(item).toBeDefined();
    if (!item) return;
    const claim = await fulfillment.claimItem({
      orderId: order.id,
      orderItemId: item.id,
      expectedProductType: 'DIGITAL',
      consumerName: DIGITAL_FULFILLMENT_CONSUMER_NAME,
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
        consumerName: DIGITAL_FULFILLMENT_CONSUMER_NAME,
        correlationId: order.id,
      }),
    );
    await prisma.$executeRaw`
      UPDATE order_items SET next_retry_at = NOW() - INTERVAL '1 second' WHERE id = ${item.id}::uuid
    `;

    const stale = await fulfillment.claimItem({
      orderId: order.id,
      orderItemId: item.id,
      expectedProductType: 'DIGITAL',
      consumerName: DIGITAL_FULFILLMENT_CONSUMER_NAME,
      leaseDurationMs: LEASE_MS,
      correlationId: order.id,
      expectedAttempts: 0,
    });
    expect(stale.kind).toBe('retry-pending');

    const dispatched = await Promise.all([
      fulfillment.dispatchDueDigitalRetry(order.id, item.id, order.id),
      fulfillment.dispatchDueDigitalRetry(order.id, item.id, order.id),
    ]);
    expect(dispatched.filter((result) => result === 'dispatched')).toHaveLength(1);
    expect((await prisma.orderItem.findUniqueOrThrow({ where: { id: item.id } })).status).toBe('PENDING');
    expect(
      await prisma.outboxEvent.count({
        where: { aggregateId: item.id, eventType: 'DIGITAL_FULFILLMENT_REQUESTED' },
      }),
    ).toBe(1);
    const staleAfterDispatch = await fulfillment.claimItem({
      orderId: order.id,
      orderItemId: item.id,
      expectedProductType: 'DIGITAL',
      consumerName: DIGITAL_FULFILLMENT_CONSUMER_NAME,
      leaseDurationMs: LEASE_MS,
      correlationId: order.id,
      expectedAttempts: 0,
    });
    expect(staleAfterDispatch.kind).toBe('stale-generation');
    const current = await fulfillment.claimItem({
      orderId: order.id,
      orderItemId: item.id,
      expectedProductType: 'DIGITAL',
      consumerName: DIGITAL_FULFILLMENT_CONSUMER_NAME,
      leaseDurationMs: LEASE_MS,
      correlationId: order.id,
      expectedAttempts: 1,
    });
    expect(current.kind).toBe('claimed');
  });

  it('does not recover a valid processing lease and recovers expired subscription items', async () => {
    const { order, items } = await createPaidOrder(['DIGITAL', 'SUBSCRIPTION', 'PHYSICAL']);
    const digitalItem = items.find((item) => item.productType === 'DIGITAL');
    expect(digitalItem).toBeDefined();
    if (!digitalItem) return;
    const subscription = items.find((item) => item.productType === 'SUBSCRIPTION');
    expect(subscription).toBeDefined();
    if (!subscription) return;
    const physical = items.find((item) => item.productType === 'PHYSICAL');
    expect(physical).toBeDefined();
    if (!physical) return;
    await fulfillment.claimItem({
      orderId: order.id,
      orderItemId: digitalItem.id,
      expectedProductType: 'DIGITAL',
      consumerName: DIGITAL_FULFILLMENT_CONSUMER_NAME,
      leaseDurationMs: LEASE_MS,
      correlationId: order.id,
      expectedAttempts: 0,
    });
    await prisma.orderItem.update({
      where: { id: subscription.id },
      data: {
        status: 'PROCESSING',
        processingToken: randomUUID(),
        processingExpiresAt: new Date(Date.now() - 1000),
        attempts: 1,
      },
    });
    await prisma.orderItem.update({
      where: { id: physical.id },
      data: {
        status: 'PROCESSING',
        processingToken: randomUUID(),
        processingExpiresAt: new Date(Date.now() - 1000),
        attempts: 1,
      },
    });
    await expect(fulfillment.recoverExpiredFulfillmentItem(order.id, digitalItem.id, order.id)).resolves.toBe('skipped');
    const recoverable = await fulfillment.listRecoverableFulfillmentItems(50);
    expect(recoverable.some((row) => row.orderItemId === subscription.id)).toBe(true);
    expect(recoverable.some((row) => row.orderItemId === digitalItem.id)).toBe(false);
    expect(recoverable.some((row) => row.orderItemId === physical.id)).toBe(false);
    await expect(fulfillment.recoverExpiredFulfillmentItem(order.id, subscription.id, order.id)).resolves.toBe('recovered');
    await expect(fulfillment.recoverExpiredFulfillmentItem(order.id, physical.id, order.id)).resolves.toBe('skipped');
  });

  it('does not deadlock when digital completion and recovery lock the same order', async () => {
    const { order, items } = await createPaidOrder();
    const item = items[0];
    expect(item).toBeDefined();
    if (!item) return;
    const claim = await fulfillment.claimItem({
      orderId: order.id,
      orderItemId: item.id,
      expectedProductType: 'DIGITAL',
      consumerName: DIGITAL_FULFILLMENT_CONSUMER_NAME,
      leaseDurationMs: LEASE_MS,
      correlationId: order.id,
      expectedAttempts: 0,
    });
    expect(claim.kind).toBe('claimed');
    if (claim.kind !== 'claimed') return;
    const messageId = randomUUID();
    await Promise.all(
      Array.from({ length: 12 }, (_, index) =>
        index % 2 === 0
          ? fulfillment.recoverExpiredFulfillmentItem(order.id, item.id, order.id)
          : prisma.$transaction(async (tx) => {
              const locked = await fulfillment.lockOrderPaymentAndItem(tx, order.id, item.id);
              if (
                !locked?.leaseValid ||
                locked.item.processingToken !== claim.claimed.processingToken
              ) {
                return;
              }
              const created = await digital.createEntitlement(tx, { orderId: order.id, orderItemId: item.id });
              await fulfillment.completeOwnedItem(tx, {
                orderId: order.id,
                orderItemId: item.id,
                processingToken: claim.claimed.processingToken,
                consumerName: DIGITAL_FULFILLMENT_CONSUMER_NAME,
                messageId,
                correlationId: order.id,
                metadata: { entitlementId: created.id },
              });
            }),
      ),
    );
    expect(await prisma.digitalEntitlement.count({ where: { orderItemId: item.id } })).toBe(1);
    expect((await prisma.orderItem.findUniqueOrThrow({ where: { id: item.id } })).status).toBe('COMPLETED');
  });

  it('completes digital fulfillment while recovery races the same expired item', async () => {
    const { order, items, customer, products } = await createPaidOrder();
    const item = items[0];
    expect(item).toBeDefined();
    if (!item) return;
    const claim = await fulfillment.claimItem({
      orderId: order.id,
      orderItemId: item.id,
      expectedProductType: 'DIGITAL',
      consumerName: DIGITAL_FULFILLMENT_CONSUMER_NAME,
      leaseDurationMs: LEASE_MS,
      correlationId: order.id,
      expectedAttempts: 0,
    });
    expect(claim.kind).toBe('claimed');
    await prisma.$executeRaw`
      UPDATE order_items
      SET processing_expires_at = NOW() - INTERVAL '1 second'
      WHERE id = ${item.id}::uuid
    `;
    const [workerResult, recoveryResult] = await Promise.all([
      worker.processRequested(envelope(order.id, item.id)),
      fulfillment.recoverExpiredFulfillmentItem(order.id, item.id, order.id),
    ]);
    expect(['ack', 'retry']).toContain(workerResult.action);
    expect(['recovered', 'skipped']).toContain(recoveryResult);
    const persisted = await prisma.orderItem.findUniqueOrThrow({ where: { id: item.id } });
    expect(['COMPLETED', 'RETRY_PENDING', 'PROCESSING']).toContain(persisted.status);
    expect(await prisma.digitalEntitlement.count({ where: { orderItemId: item.id } })).toBeLessThanOrEqual(1);
    if (persisted.status === 'COMPLETED') {
      await digital.assertCompletedEntitlement(item.id, customer.id, products[0].id);
    }
  });

  it('reconciles an expired digital item that already has a matching entitlement', async () => {
    const { order, items, customer, products } = await createPaidOrder();
    const item = items[0];
    expect(item).toBeDefined();
    if (!item) return;
    await fulfillment.claimItem({
      orderId: order.id,
      orderItemId: item.id,
      expectedProductType: 'DIGITAL',
      consumerName: DIGITAL_FULFILLMENT_CONSUMER_NAME,
      leaseDurationMs: LEASE_MS,
      correlationId: order.id,
      expectedAttempts: 0,
    });
    await prisma.digitalEntitlement.create({
      data: {
        customerId: customer.id,
        productId: products[0].id,
        orderItemId: item.id,
      },
    });
    await prisma.$executeRaw`
      UPDATE order_items
      SET processing_expires_at = NOW() - INTERVAL '1 second'
      WHERE id = ${item.id}::uuid
    `;
    await expect(fulfillment.recoverExpiredFulfillmentItem(order.id, item.id, order.id)).resolves.toBe('recovered');
    const persisted = await prisma.orderItem.findUniqueOrThrow({ where: { id: item.id } });
    expect(persisted.status).toBe('COMPLETED');
    expect(await prisma.digitalEntitlement.count({ where: { orderItemId: item.id } })).toBe(1);
  });

  it('fails an expired digital item whose entitlement identity does not match', async () => {
    const { order, items, customer } = await createPaidOrder();
    const item = items[0];
    expect(item).toBeDefined();
    if (!item) return;
    const otherProduct = await prisma.product.create({
      data: { name: `mismatch ${randomUUID()}`, type: 'DIGITAL', price: 100000n },
    });
    cleanup.push(async () => {
      await prisma.digitalEntitlement.deleteMany({ where: { orderItemId: item.id } });
      await prisma.product.deleteMany({ where: { id: otherProduct.id } });
    });
    await fulfillment.claimItem({
      orderId: order.id,
      orderItemId: item.id,
      expectedProductType: 'DIGITAL',
      consumerName: DIGITAL_FULFILLMENT_CONSUMER_NAME,
      leaseDurationMs: LEASE_MS,
      correlationId: order.id,
      expectedAttempts: 0,
    });
    await prisma.digitalEntitlement.create({
      data: {
        customerId: customer.id,
        productId: otherProduct.id,
        orderItemId: item.id,
      },
    });
    await prisma.$executeRaw`
      UPDATE order_items
      SET processing_expires_at = NOW() - INTERVAL '1 second'
      WHERE id = ${item.id}::uuid
    `;
    await expect(fulfillment.recoverExpiredFulfillmentItem(order.id, item.id, order.id)).resolves.toBe('recovered');
    const persisted = await prisma.orderItem.findUniqueOrThrow({ where: { id: item.id } });
    expect(persisted.status).toBe('FAILED');
    expect(persisted.failureReason).toBe('INCONSISTENT_ENTITLEMENT');
    expect(await prisma.digitalEntitlement.count({ where: { orderItemId: item.id } })).toBe(1);
  });

  it('recovers stale paid PENDING items without duplicating unpublished outbox events', async () => {
    const { order, items } = await createPaidOrder();
    const item = items[0];
    expect(item).toBeDefined();
    if (!item) return;
    await prisma.$executeRaw`
      UPDATE order_items
      SET updated_at = NOW() - INTERVAL '2 minutes'
      WHERE id = ${item.id}::uuid
    `;
    const listed = await fulfillment.listStalePendingFulfillmentItems(50);
    expect(listed.some((row) => row.orderItemId === item.id)).toBe(true);

    const [first, second] = await Promise.all([
      fulfillment.recoverStalePendingFulfillmentItem(order.id, item.id, order.id),
      fulfillment.recoverStalePendingFulfillmentItem(order.id, item.id, order.id),
    ]);
    expect([first, second].filter((result) => result === 'recovered')).toHaveLength(1);
    expect(await prisma.outboxEvent.count({ where: { aggregateId: item.id } })).toBe(1);

    await prisma.$executeRaw`
      UPDATE order_items
      SET updated_at = NOW() - INTERVAL '2 minutes'
      WHERE id = ${item.id}::uuid
    `;
    await expect(fulfillment.recoverStalePendingFulfillmentItem(order.id, item.id, order.id)).resolves.toBe('skipped');
    expect(await prisma.outboxEvent.count({ where: { aggregateId: item.id } })).toBe(1);
  });

  it('still claims a delayed original message after pending recovery schedules a replacement', async () => {
    const { order, items } = await createPaidOrder();
    const item = items[0];
    expect(item).toBeDefined();
    if (!item) return;
    await prisma.$executeRaw`
      UPDATE order_items
      SET updated_at = NOW() - INTERVAL '2 minutes'
      WHERE id = ${item.id}::uuid
    `;
    await expect(fulfillment.recoverStalePendingFulfillmentItem(order.id, item.id, order.id)).resolves.toBe('recovered');
    const claimed = await fulfillment.claimItem({
      orderId: order.id,
      orderItemId: item.id,
      expectedProductType: 'DIGITAL',
      consumerName: DIGITAL_FULFILLMENT_CONSUMER_NAME,
      leaseDurationMs: LEASE_MS,
      correlationId: order.id,
      expectedAttempts: 0,
    });
    expect(claimed.kind).toBe('claimed');
  });

  it('fails a stale PENDING item after pending recovery outbox events are exhausted', async () => {
    const { order, items } = await createPaidOrder();
    const item = items[0];
    expect(item).toBeDefined();
    if (!item) return;
    for (let index = 0; index < 4; index += 1) {
      await prisma.outboxEvent.create({
        data: {
          eventId: randomUUID(),
          eventType: 'DIGITAL_FULFILLMENT_REQUESTED',
          aggregateType: 'order_item',
          aggregateId: item.id,
          payload: { orderId: order.id, orderItemId: item.id, expectedAttempts: 0 },
          status: 'PUBLISHED',
        },
      });
    }
    await prisma.$executeRaw`
      UPDATE order_items
      SET updated_at = NOW() - INTERVAL '2 minutes'
      WHERE id = ${item.id}::uuid
    `;
    await expect(fulfillment.recoverStalePendingFulfillmentItem(order.id, item.id, order.id)).resolves.toBe('failed');
    const persisted = await prisma.orderItem.findUniqueOrThrow({ where: { id: item.id } });
    expect(persisted.status).toBe('FAILED');
    expect(persisted.attempts).toBe(0);
  });
});

