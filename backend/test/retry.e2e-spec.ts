import { randomUUID } from 'node:crypto';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { authedRequest, signupAccessToken } from './e2e-auth.js';
import { loadAppModule } from './load-app-module.js';
import { DIGITAL_FULFILLMENT_CONSUMER_NAME } from '../src/modules/fulfillment/fulfillment.constants.js';

describe('Manual order retry (e2e)', () => {
  const originalArgv = process.argv;
  let app: NestExpressApplication;
  let prisma: import('../src/database/prisma.service.js').PrismaService;
  let fulfillment: import('../src/modules/fulfillment/fulfillment.service.js').FulfillmentService;
  let orderRetryTestHooks: typeof import('../src/modules/orders/order-retry.constants.js').orderRetryTestHooks;
  let accessToken = '';
  const cleanup: Array<() => Promise<void>> = [];

  beforeAll(async () => {
    const { AppModule } = await loadAppModule('--backend');
    const { configureHttpApp } = await import('../src/common/http-app.js');
    const { PrismaService } = await import('../src/database/prisma.service.js');
    const { FulfillmentService } = await import('../src/modules/fulfillment/fulfillment.service.js');
    ({ orderRetryTestHooks } = await import('../src/modules/orders/order-retry.constants.js'));
    const moduleRef = await Test.createTestingModule({ imports: [AppModule.forRoot()] }).compile();
    app = moduleRef.createNestApplication<NestExpressApplication>({ logger: false });
    configureHttpApp(app);
    await app.init();
    prisma = app.get(PrismaService);
    fulfillment = app.get(FulfillmentService);
    accessToken = await signupAccessToken(app);
  });

  afterEach(async () => {
    orderRetryTestHooks.afterItemUpdate = undefined;
    orderRetryTestHooks.afterOrderUpdate = undefined;
    orderRetryTestHooks.afterRetryEvent = undefined;
    orderRetryTestHooks.afterOutboxInsert = undefined;
    while (cleanup.length > 0) await cleanup.pop()?.();
  });

  afterAll(async () => {
    await app?.close();
    process.argv = originalArgv;
  });

  const http = () => authedRequest(app, accessToken);

  async function createPaidFailedOrder(options?: {
    productType?: 'DIGITAL' | 'SUBSCRIPTION' | 'PHYSICAL';
    failureReason?: string;
    attempts?: number;
    maxAttempts?: number;
    orderStatus?: 'FAILED' | 'PARTIALLY_FAILED' | 'PROCESSING' | 'COMPLETED' | 'CANCELLED';
    itemStatus?: 'FAILED' | 'COMPLETED' | 'PROCESSING' | 'PENDING' | 'RETRY_PENDING' | 'CANCELLED';
    paymentStatus?: 'SUCCEEDED' | 'FAILED' | 'PENDING';
    quantity?: number;
    available?: number;
  }) {
    const productType = options?.productType ?? 'PHYSICAL';
    const quantity = options?.quantity ?? (productType === 'PHYSICAL' ? 2 : 1);
    const customer = await prisma.customer.create({ data: { firstName: 'تلاش', lastName: 'مجدد' } });
    const product = await prisma.product.create({
      data: {
        name: `${productType} ${randomUUID()}`,
        type: productType,
        price: 100000n,
        subscriptionDurationDays: productType === 'SUBSCRIPTION' ? 30 : null,
      },
    });
    let inventoryId: string | null = null;
    if (productType === 'PHYSICAL') {
      const inventory = await prisma.inventory.create({
        data: { productId: product.id, availableQuantity: options?.available ?? 1, reservedQuantity: 0 },
      });
      inventoryId = inventory.id;
    }
    const itemStatus = options?.itemStatus ?? 'FAILED';
    const order = await prisma.order.create({
      data: {
        customerId: customer.id,
        status: options?.orderStatus ?? 'FAILED',
        totalAmount: 100000n * BigInt(quantity),
        idempotencyKey: randomUUID(),
        requestHash: 'a'.repeat(64),
        failureReason: 'one or more order items failed',
        orderItems: {
          create: [
            {
              productId: product.id,
              productType,
              quantity,
              unitPrice: 100000n,
              totalAmount: 100000n * BigInt(quantity),
              subscriptionDurationDays: productType === 'SUBSCRIPTION' ? 30 : null,
              status: itemStatus,
              attempts: options?.attempts ?? 3,
              maxAttempts: options?.maxAttempts ?? 3,
              failureReason: itemStatus === 'FAILED' ? (options?.failureReason ?? 'INSUFFICIENT_INVENTORY') : null,
              completedAt: itemStatus === 'COMPLETED' ? new Date() : null,
              nextRetryAt: itemStatus === 'RETRY_PENDING' ? new Date() : null,
              processingToken: itemStatus === 'PROCESSING' ? randomUUID() : null,
              processingExpiresAt: itemStatus === 'PROCESSING' ? new Date(Date.now() + 30_000) : null,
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
        status: options?.paymentStatus ?? 'SUCCEEDED',
        reference: `pay_${order.id}`,
        paidAt: (options?.paymentStatus ?? 'SUCCEEDED') === 'SUCCEEDED' ? new Date() : null,
      },
    });
    const item = order.orderItems[0];
    if (!item) throw new Error('Order item was not created');
    cleanup.push(async () => {
      await prisma.digitalEntitlement.deleteMany({ where: { orderItemId: item.id } });
      await prisma.subscriptionActivation.deleteMany({ where: { orderItemId: item.id } });
      await prisma.shipment.deleteMany({ where: { orderItemId: item.id } });
      await prisma.inventoryReservation.deleteMany({ where: { orderItemId: item.id } });
      await prisma.outboxEvent.deleteMany({ where: { aggregateId: item.id } });
      await prisma.orderEvent.deleteMany({ where: { orderId: order.id } });
      await prisma.processedMessage.deleteMany({ where: { messageId: { startsWith: item.id } } });
      await prisma.orderItem.deleteMany({ where: { orderId: order.id } });
      await prisma.payment.deleteMany({ where: { orderId: order.id } });
      await prisma.order.deleteMany({ where: { id: order.id } });
      if (inventoryId) await prisma.inventory.deleteMany({ where: { id: inventoryId } });
      await prisma.product.deleteMany({ where: { id: product.id } });
      await prisma.customer.deleteMany({ where: { id: customer.id } });
    });
    return { customer, product, order, item, inventoryId };
  }

  async function withFailingWrite(
    sql: { trigger: string; table: string; event: string },
    run: () => Promise<void>,
  ) {
    const suffix = randomUUID().replaceAll('-', '');
    const fn = `orderflow_retry_fail_${suffix}`;
    const trigger = `orderflow_retry_fail_${suffix}_trg`;
    await prisma.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION ${fn}() RETURNS trigger AS $$
      BEGIN
        RAISE EXCEPTION 'forced retry failure';
      END;
      $$ LANGUAGE plpgsql;
    `);
    await prisma.$executeRawUnsafe(`
      CREATE TRIGGER ${trigger}
      ${sql.event} ON ${sql.table}
      FOR EACH ROW
      EXECUTE FUNCTION ${fn}();
    `);
    try {
      await run();
    } finally {
      await prisma.$executeRawUnsafe(`DROP TRIGGER IF EXISTS ${trigger} ON ${sql.table}`);
      await prisma.$executeRawUnsafe(`DROP FUNCTION IF EXISTS ${fn}()`);
    }
  }

  it('requires bearer authentication', async () => {
    const { order } = await createPaidFailedOrder();
    await request(app.getHttpServer()).post(`/api/v1/orders/${order.id}/retry`).expect(401);
  });

  it('schedules paid failed physical, digital and subscription items', async () => {
    for (const productType of ['PHYSICAL', 'DIGITAL', 'SUBSCRIPTION'] as const) {
      const { order, item } = await createPaidFailedOrder({
        productType,
        failureReason: productType === 'PHYSICAL' ? 'INSUFFICIENT_INVENTORY' : 'fulfillment attempts exhausted',
      });
      const response = await http().post(`/api/v1/orders/${order.id}/items/${item.id}/retry`).expect(202);
      expect(response.body).toMatchObject({
        orderId: order.id,
        status: 'PROCESSING',
        scheduledCount: 1,
        scheduledItemIds: [item.id],
      });
      const persisted = await prisma.orderItem.findUniqueOrThrow({ where: { id: item.id } });
      expect(persisted.status).toBe('PENDING');
      expect(persisted.attempts).toBe(3);
      expect(persisted.maxAttempts).toBe(6);
      expect(persisted.failureReason).toBeNull();
      expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe('PROCESSING');
      expect((await prisma.payment.findUniqueOrThrow({ where: { orderId: order.id } })).status).toBe('SUCCEEDED');
      const events = await prisma.orderEvent.findMany({ where: { orderItemId: item.id, eventType: 'RETRY_SCHEDULED' } });
      expect(events).toHaveLength(1);
      expect(events[0]?.metadata).toMatchObject({ trigger: 'MANUAL', attempts: 3, previousMaxAttempts: 3, newMaxAttempts: 6 });
      const outbox = await prisma.outboxEvent.findMany({ where: { aggregateId: item.id } });
      expect(outbox).toHaveLength(1);
      expect(outbox[0]?.payload).toMatchObject({ orderId: order.id, orderItemId: item.id, expectedAttempts: 3 });
    }
  });

  it('rejects retry while recovery still owns a RETRY_PENDING item', async () => {
    const current = await createPaidFailedOrder({ itemStatus: 'RETRY_PENDING', orderStatus: 'PROCESSING' });
    await http().post(`/api/v1/orders/${current.order.id}/items/${current.item.id}/retry`).expect(409);
    expect((await prisma.orderItem.findUniqueOrThrow({ where: { id: current.item.id } })).status).toBe('RETRY_PENDING');
  });

  it('rejects unpaid, failed-payment, cancelled, completed and non-failed items', async () => {
    const unpaid = await createPaidFailedOrder({ paymentStatus: 'PENDING', orderStatus: 'PROCESSING' });
    await http().post(`/api/v1/orders/${unpaid.order.id}/retry`).expect(409);

    const failedPayment = await createPaidFailedOrder({ paymentStatus: 'FAILED' });
    await http().post(`/api/v1/orders/${failedPayment.order.id}/retry`).expect(409);

    const cancelled = await createPaidFailedOrder({ orderStatus: 'CANCELLED' });
    await http().post(`/api/v1/orders/${cancelled.order.id}/retry`).expect(409);

    const completed = await createPaidFailedOrder({ orderStatus: 'COMPLETED', itemStatus: 'COMPLETED' });
    await http().post(`/api/v1/orders/${completed.order.id}/items/${completed.item.id}/retry`).expect(409);

    for (const itemStatus of ['COMPLETED', 'PROCESSING', 'PENDING', 'RETRY_PENDING', 'CANCELLED'] as const) {
      const current = await createPaidFailedOrder({
        itemStatus,
        orderStatus: itemStatus === 'COMPLETED' ? 'COMPLETED' : 'PROCESSING',
      });
      await http().post(`/api/v1/orders/${current.order.id}/items/${current.item.id}/retry`).expect(409);
    }
  });

  it('returns 404 for a missing order or an item from another order', async () => {
    await http().post(`/api/v1/orders/${randomUUID()}/retry`).expect(404);
    const first = await createPaidFailedOrder();
    const second = await createPaidFailedOrder();
    await http().post(`/api/v1/orders/${first.order.id}/items/${second.item.id}/retry`).expect(404);
  });

  it('rejects lifetime attempt limits and inconsistent fulfillment effects', async () => {
    const exhausted = await createPaidFailedOrder({ attempts: 12, maxAttempts: 12 });
    await http().post(`/api/v1/orders/${exhausted.order.id}/items/${exhausted.item.id}/retry`).expect(409);

    const inconsistent = await createPaidFailedOrder({ productType: 'DIGITAL', failureReason: 'fulfillment failed' });
    await prisma.digitalEntitlement.create({
      data: {
        customerId: inconsistent.customer.id,
        productId: inconsistent.product.id,
        orderItemId: inconsistent.item.id,
      },
    });
    await http().post(`/api/v1/orders/${inconsistent.order.id}/items/${inconsistent.item.id}/retry`).expect(409);

    const integrity = await createPaidFailedOrder({
      productType: 'DIGITAL',
      failureReason: 'Order item does not belong to the order',
    });
    await http().post(`/api/v1/orders/${integrity.order.id}/items/${integrity.item.id}/retry`).expect(409);
  });

  it('lets exactly one of 20 concurrent item retries succeed', { timeout: 30_000 }, async () => {
    const { order, item } = await createPaidFailedOrder();
    const results = await Promise.all(
      Array.from({ length: 20 }, () => http().post(`/api/v1/orders/${order.id}/items/${item.id}/retry`)),
    );
    expect(results.filter((row) => row.status === 202)).toHaveLength(1);
    expect(results.filter((row) => row.status === 409)).toHaveLength(19);
    expect(await prisma.outboxEvent.count({ where: { aggregateId: item.id } })).toBe(1);
    expect(await prisma.orderEvent.count({ where: { orderItemId: item.id, eventType: 'RETRY_SCHEDULED' } })).toBe(1);
  });

  it('rejects a concurrent order-level retry after an item-level retry', { timeout: 30_000 }, async () => {
    const { order, item } = await createPaidFailedOrder();
    const [orderRetry, itemRetry] = await Promise.all([
      http().post(`/api/v1/orders/${order.id}/retry`),
      http().post(`/api/v1/orders/${order.id}/items/${item.id}/retry`),
    ]);
    const statuses = [orderRetry.status, itemRetry.status].toSorted((left, right) => left - right);
    expect(statuses).toEqual([202, 409]);
    expect(await prisma.outboxEvent.count({ where: { aggregateId: item.id } })).toBe(1);
  });

  it('retries different failed items in the same order concurrently', { timeout: 30_000 }, async () => {
    const customer = await prisma.customer.create({ data: { firstName: 'همزمان', lastName: 'آیتم' } });
    const firstProduct = await prisma.product.create({ data: { name: `d1 ${randomUUID()}`, type: 'DIGITAL', price: 100000n } });
    const secondProduct = await prisma.product.create({ data: { name: `d2 ${randomUUID()}`, type: 'DIGITAL', price: 100000n } });
    const order = await prisma.order.create({
      data: {
        customerId: customer.id,
        status: 'FAILED',
        totalAmount: 200000n,
        idempotencyKey: randomUUID(),
        requestHash: 'b'.repeat(64),
        orderItems: {
          create: [
            {
              productId: firstProduct.id,
              productType: 'DIGITAL',
              quantity: 1,
              unitPrice: 100000n,
              totalAmount: 100000n,
              status: 'FAILED',
              attempts: 3,
              maxAttempts: 3,
              failureReason: 'fulfillment attempts exhausted',
            },
            {
              productId: secondProduct.id,
              productType: 'DIGITAL',
              quantity: 1,
              unitPrice: 100000n,
              totalAmount: 100000n,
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
      data: { orderId: order.id, amount: order.totalAmount, status: 'SUCCEEDED', reference: `pay_${order.id}`, paidAt: new Date() },
    });
    const [firstItem, secondItem] = order.orderItems;
    if (!firstItem || !secondItem) throw new Error('Expected two failed items');
    cleanup.push(async () => {
      await prisma.outboxEvent.deleteMany({ where: { aggregateId: { in: [firstItem.id, secondItem.id] } } });
      await prisma.orderEvent.deleteMany({ where: { orderId: order.id } });
      await prisma.orderItem.deleteMany({ where: { orderId: order.id } });
      await prisma.payment.deleteMany({ where: { orderId: order.id } });
      await prisma.order.deleteMany({ where: { id: order.id } });
      await prisma.product.deleteMany({ where: { id: { in: [firstProduct.id, secondProduct.id] } } });
      await prisma.customer.deleteMany({ where: { id: customer.id } });
    });

    const results = await Promise.all([
      http().post(`/api/v1/orders/${order.id}/items/${firstItem.id}/retry`),
      http().post(`/api/v1/orders/${order.id}/items/${secondItem.id}/retry`),
    ]);
    expect(results.map((row) => row.status).toSorted((left, right) => left - right)).toEqual([202, 202]);
    expect(await prisma.outboxEvent.count({ where: { aggregateId: { in: [firstItem.id, secondItem.id] } } })).toBe(2);
  });

  it('does not let a stale message claim the new retry generation', async () => {
    const { order, item } = await createPaidFailedOrder({ productType: 'DIGITAL', failureReason: 'fulfillment failed' });
    await prisma.processedMessage.create({
      data: { consumerName: DIGITAL_FULFILLMENT_CONSUMER_NAME, messageId: `${item.id}-original` },
    });
    await http().post(`/api/v1/orders/${order.id}/items/${item.id}/retry`).expect(202);
    const stale = await fulfillment.claimItem({
      orderId: order.id,
      orderItemId: item.id,
      expectedProductType: 'DIGITAL',
      consumerName: DIGITAL_FULFILLMENT_CONSUMER_NAME,
      leaseDurationMs: 30_000,
      correlationId: order.id,
      expectedAttempts: 0,
    });
    expect(stale.kind).toBe('stale-generation');
    const claimed = await fulfillment.claimItem({
      orderId: order.id,
      orderItemId: item.id,
      expectedProductType: 'DIGITAL',
      consumerName: DIGITAL_FULFILLMENT_CONSUMER_NAME,
      leaseDurationMs: 30_000,
      correlationId: order.id,
      expectedAttempts: 3,
    });
    expect(claimed.kind).toBe('claimed');
    expect(
      await prisma.processedMessage.findUnique({
        where: { consumerName_messageId: { consumerName: DIGITAL_FULFILLMENT_CONSUMER_NAME, messageId: `${item.id}-original` } },
      }),
    ).not.toBeNull();
  });

  it('rolls back retry scheduling when a later write fails', async () => {
    const cases: Array<{ trigger: string; table: string; event: string }> = [
      { trigger: 'item', table: 'orders', event: 'BEFORE UPDATE' },
      { trigger: 'order', table: 'order_events', event: 'BEFORE INSERT' },
      { trigger: 'event', table: 'outbox_events', event: 'BEFORE INSERT' },
    ];
    for (const current of cases) {
      const { order, item } = await createPaidFailedOrder();
      await withFailingWrite(current, async () => {
        await http().post(`/api/v1/orders/${order.id}/items/${item.id}/retry`).expect(500);
      });
      const persisted = await prisma.orderItem.findUniqueOrThrow({ where: { id: item.id } });
      expect(persisted.status).toBe('FAILED');
      expect(persisted.maxAttempts).toBe(3);
      expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe('FAILED');
      expect(await prisma.outboxEvent.count({ where: { aggregateId: item.id } })).toBe(0);
      expect(await prisma.orderEvent.count({ where: { orderItemId: item.id, eventType: 'RETRY_SCHEDULED' } })).toBe(0);
    }

    const hooked = await createPaidFailedOrder();
    orderRetryTestHooks.afterItemUpdate = () => {
      throw new Error('injected after item update');
    };
    await http().post(`/api/v1/orders/${hooked.order.id}/items/${hooked.item.id}/retry`).expect(500);
    expect((await prisma.orderItem.findUniqueOrThrow({ where: { id: hooked.item.id } })).status).toBe('FAILED');
  });

  it('reopens a partially failed order and skips ineligible failed items', async () => {
    const customer = await prisma.customer.create({ data: { firstName: 'جزئی', lastName: 'ناموفق' } });
    const digital = await prisma.product.create({ data: { name: `d ${randomUUID()}`, type: 'DIGITAL', price: 100000n } });
    const physical = await prisma.product.create({ data: { name: `p ${randomUUID()}`, type: 'PHYSICAL', price: 100000n } });
    await prisma.inventory.create({ data: { productId: physical.id, availableQuantity: 1, reservedQuantity: 0 } });
    const order = await prisma.order.create({
      data: {
        customerId: customer.id,
        status: 'PARTIALLY_FAILED',
        totalAmount: 300000n,
        idempotencyKey: randomUUID(),
        requestHash: 'c'.repeat(64),
        completedAt: new Date(),
        orderItems: {
          create: [
            {
              productId: digital.id,
              productType: 'DIGITAL',
              quantity: 1,
              unitPrice: 100000n,
              totalAmount: 100000n,
              status: 'COMPLETED',
              attempts: 1,
              maxAttempts: 3,
              completedAt: new Date(),
            },
            {
              productId: physical.id,
              productType: 'PHYSICAL',
              quantity: 2,
              unitPrice: 100000n,
              totalAmount: 200000n,
              status: 'FAILED',
              attempts: 1,
              maxAttempts: 3,
              failureReason: 'INSUFFICIENT_INVENTORY',
            },
          ],
        },
      },
      include: { orderItems: true },
    });
    await prisma.payment.create({
      data: { orderId: order.id, amount: order.totalAmount, status: 'SUCCEEDED', reference: `pay_${order.id}`, paidAt: new Date() },
    });
    const physicalItem = order.orderItems.find((row) => row.productType === 'PHYSICAL');
    if (!physicalItem) throw new Error('Physical item missing');
    cleanup.push(async () => {
      await prisma.outboxEvent.deleteMany({ where: { aggregateId: physicalItem.id } });
      await prisma.orderEvent.deleteMany({ where: { orderId: order.id } });
      await prisma.orderItem.deleteMany({ where: { orderId: order.id } });
      await prisma.payment.deleteMany({ where: { orderId: order.id } });
      await prisma.order.deleteMany({ where: { id: order.id } });
      await prisma.inventory.deleteMany({ where: { productId: physical.id } });
      await prisma.product.deleteMany({ where: { id: { in: [digital.id, physical.id] } } });
      await prisma.customer.deleteMany({ where: { id: customer.id } });
    });

    const response = await http().post(`/api/v1/orders/${order.id}/retry`).expect(202);
    expect(response.body.scheduledItemIds).toEqual([physicalItem.id]);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe('PROCESSING');
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).completedAt).toBeNull();
  });
});
