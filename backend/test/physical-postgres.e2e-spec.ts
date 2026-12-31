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
import { PHYSICAL_FULFILLMENT_CONSUMER_NAME } from '../src/modules/fulfillment/fulfillment.constants.js';
import { FulfillmentService } from '../src/modules/fulfillment/fulfillment.service.js';
import { InventoriesService } from '../src/modules/inventories/inventories.service.js';
import { OrderEventsService } from '../src/modules/order-events/order-events.service.js';
import { OrderFinalizationService } from '../src/modules/orders/order-finalization.service.js';
import { physicalFulfillmentTestHooks } from '../src/modules/physical/physical.constants.js';
import { PhysicalService } from '../src/modules/physical/physical.service.js';
import { PhysicalWorkerService } from '../src/modules/physical/physical-worker.service.js';
import { ShipmentsService } from '../src/modules/shipments/shipments.service.js';
import { SubscriptionWorkerService } from '../src/modules/subscriptions/subscription-worker.service.js';
import { SubscriptionsService } from '../src/modules/subscriptions/subscriptions.service.js';

const LEASE_MS = 30_000;

function requireFirst<T>(rows: T[], label: string): T {
  const row = rows[0];
  if (row === undefined) throw new Error(`Missing ${label}`);
  return row;
}

describe('Physical fulfillment PostgreSQL processing (e2e)', () => {
  let moduleRef: TestingModule;
  let prisma: PrismaService;
  let fulfillment: FulfillmentService;
  let worker: PhysicalWorkerService;
  let digitalWorker: DigitalWorkerService;
  let subscriptionWorker: SubscriptionWorkerService;
  let inventories: InventoriesService;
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
        InventoriesService,
        ShipmentsService,
        PhysicalService,
        PhysicalWorkerService,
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
    worker = moduleRef.get(PhysicalWorkerService);
    digitalWorker = moduleRef.get(DigitalWorkerService);
    subscriptionWorker = moduleRef.get(SubscriptionWorkerService);
    inventories = moduleRef.get(InventoriesService);
  });

  afterEach(async () => {
    physicalFulfillmentTestHooks.afterInventoryDecrement = undefined;
    physicalFulfillmentTestHooks.afterReservationCreate = undefined;
    physicalFulfillmentTestHooks.afterShipmentCreate = undefined;
    physicalFulfillmentTestHooks.beforeProcessedMessage = undefined;
    physicalFulfillmentTestHooks.beforeCommit = undefined;
    while (cleanup.length > 0) await cleanup.pop()?.();
  });

  afterAll(async () => {
    await moduleRef?.close();
  });

  async function createPhysicalCatalog(available: number, productCount = 1) {
    const customer = await prisma.customer.create({ data: { firstName: 'تحقق', lastName: 'فیزیکی' } });
    const products = [];
    for (let index = 0; index < productCount; index += 1) {
      const product = await prisma.product.create({
        data: { name: `فیزیکی ${randomUUID()}`, type: 'PHYSICAL', price: 100000n },
      });
      const inventory = await prisma.inventory.create({
        data: { productId: product.id, availableQuantity: available, reservedQuantity: 0 },
      });
      products.push({ product, inventory });
    }
    cleanup.push(async () => {
      await prisma.customer.deleteMany({ where: { id: customer.id } }).catch(() => undefined);
    });
    return { customer, products };
  }

  async function createPaidPhysicalOrders(
    count: number,
    available: number,
    quantity = 1,
    productCount = 1,
  ) {
    const { customer, products } = await createPhysicalCatalog(available, productCount);
    const created: Array<{ orderId: string; itemId: string; productId: string; inventoryId: string }> = [];
    for (let index = 0; index < count; index += 1) {
      const catalog = requireFirst(products.slice(index % products.length, (index % products.length) + 1), 'physical catalog');
      const order = await prisma.order.create({
        data: {
          customerId: customer.id,
          status: 'PAID',
          totalAmount: 100000n * BigInt(quantity),
          idempotencyKey: randomUUID(),
          requestHash: 'd'.repeat(64),
          orderItems: {
            create: [
              {
                productId: catalog.product.id,
                productType: 'PHYSICAL',
                quantity,
                unitPrice: 100000n,
                totalAmount: 100000n * BigInt(quantity),
                status: 'PENDING',
                maxAttempts: 3,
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
      const item = requireFirst(order.orderItems, 'physical item');
      created.push({
        orderId: order.id,
        itemId: item.id,
        productId: catalog.product.id,
        inventoryId: catalog.inventory.id,
      });
    }
    cleanup.push(async () => {
      const itemIds = created.map((row) => row.itemId);
      const orderIds = created.map((row) => row.orderId);
      await prisma.shipment.deleteMany({ where: { orderItemId: { in: itemIds } } });
      await prisma.inventoryReservation.deleteMany({ where: { orderItemId: { in: itemIds } } });
      await prisma.processedMessage.deleteMany({
        where: { consumerName: PHYSICAL_FULFILLMENT_CONSUMER_NAME },
      });
      await prisma.outboxEvent.deleteMany({ where: { aggregateId: { in: itemIds } } });
      await prisma.orderEvent.deleteMany({ where: { orderId: { in: orderIds } } });
      await prisma.orderItem.deleteMany({ where: { orderId: { in: orderIds } } });
      await prisma.payment.deleteMany({ where: { orderId: { in: orderIds } } });
      await prisma.order.deleteMany({ where: { id: { in: orderIds } } });
      await prisma.inventory.deleteMany({ where: { id: { in: products.map((row) => row.inventory.id) } } });
      await prisma.product.deleteMany({ where: { id: { in: products.map((row) => row.product.id) } } });
    });
    return { customer, products, orders: created };
  }

  function envelope(orderId: string, orderItemId: string, messageId = randomUUID(), expectedAttempts = 0) {
    return {
      messageId,
      eventType: 'PHYSICAL_FULFILLMENT_REQUESTED' as const,
      version: 1,
      correlationId: orderId,
      occurredAt: new Date().toISOString(),
      payload: { orderId, orderItemId, expectedAttempts },
    };
  }

  it('fulfills a paid physical item with one confirmed reservation and one shipment', async () => {
    const { orders } = await createPaidPhysicalOrders(1, 3, 2);
    const current = requireFirst(orders, 'physical order');
    await expect(worker.processRequested(envelope(current.orderId, current.itemId))).resolves.toEqual({ action: 'ack' });
    const item = await prisma.orderItem.findUniqueOrThrow({
      where: { id: current.itemId },
      include: { inventoryReservation: true, shipment: true },
    });
    expect(item.status).toBe('COMPLETED');
    expect(item.inventoryReservation?.status).toBe('CONFIRMED');
    expect(item.shipment?.status).toBe('CREATED');
    expect(item.shipment?.trackingCode).toBeTruthy();
    const inventory = await prisma.inventory.findUniqueOrThrow({ where: { id: current.inventoryId } });
    expect(inventory.availableQuantity).toBe(1);
    expect(inventory.reservedQuantity).toBe(0);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: current.orderId } })).status).toBe('COMPLETED');
  });

  it('allows exactly one success among 100 concurrent purchases of one unit', { timeout: 60_000 }, async () => {
    const { orders, products } = await createPaidPhysicalOrders(100, 1, 1);
    await Promise.all(orders.map((row) => worker.processRequested(envelope(row.orderId, row.itemId))));
    const completed = await prisma.orderItem.count({
      where: { id: { in: orders.map((row) => row.itemId) }, status: 'COMPLETED' },
    });
    const failed = await prisma.orderItem.count({
      where: { id: { in: orders.map((row) => row.itemId) }, status: 'FAILED' },
    });
    expect(completed).toBe(1);
    expect(failed).toBe(99);
    const inventory = await prisma.inventory.findUniqueOrThrow({ where: { id: requireFirst(products, 'physical product').inventory.id } });
    expect(inventory.availableQuantity).toBe(0);
    expect(inventory.reservedQuantity).toBe(0);
    expect(inventory.availableQuantity).toBeGreaterThanOrEqual(0);
    expect(await prisma.shipment.count({ where: { orderItemId: { in: orders.map((row) => row.itemId) } } })).toBe(1);
    expect(
      await prisma.inventoryReservation.count({
        where: { orderItemId: { in: orders.map((row) => row.itemId) }, status: 'CONFIRMED' },
      }),
    ).toBe(1);
  });

  it('lets multiple customers compete for limited stock without overselling', { timeout: 40_000 }, async () => {
    const { orders, products } = await createPaidPhysicalOrders(8, 3, 1);
    await Promise.all(orders.map((row) => worker.processRequested(envelope(row.orderId, row.itemId))));
    expect(
      await prisma.orderItem.count({ where: { id: { in: orders.map((row) => row.itemId) }, status: 'COMPLETED' } }),
    ).toBe(3);
    const inventory = await prisma.inventory.findUniqueOrThrow({ where: { id: requireFirst(products, 'physical product').inventory.id } });
    expect(inventory.availableQuantity).toBe(0);
    expect(inventory.reservedQuantity).toBe(0);
  });

  it('processes different products concurrently', async () => {
    const { orders } = await createPaidPhysicalOrders(4, 2, 1, 2);
    await Promise.all(orders.map((row) => worker.processRequested(envelope(row.orderId, row.itemId))));
    expect(
      await prisma.orderItem.count({ where: { id: { in: orders.map((row) => row.itemId) }, status: 'COMPLETED' } }),
    ).toBe(4);
  });

  it('fails a purchase whose quantity exceeds available inventory', async () => {
    const { orders } = await createPaidPhysicalOrders(1, 1, 2);
    const current = requireFirst(orders, 'physical order');
    await expect(worker.processRequested(envelope(current.orderId, current.itemId))).resolves.toEqual({ action: 'ack' });
    const item = await prisma.orderItem.findUniqueOrThrow({ where: { id: current.itemId } });
    expect(item.status).toBe('FAILED');
    expect(item.failureReason).toBe('INSUFFICIENT_INVENTORY');
    expect((await prisma.order.findUniqueOrThrow({ where: { id: current.orderId } })).status).toBe('FAILED');
    const inventory = await prisma.inventory.findUniqueOrThrow({ where: { id: current.inventoryId } });
    expect(inventory.availableQuantity).toBe(1);
  });

  it('keeps restock and reservation concurrent updates consistent', async () => {
    const { orders, products } = await createPaidPhysicalOrders(1, 0, 1);
    const current = requireFirst(orders, 'physical order');
    await Promise.all([
      inventories.restock(requireFirst(products, 'physical product').inventory.id, 1),
      worker.processRequested(envelope(current.orderId, current.itemId)),
    ]);
    const inventory = await prisma.inventory.findUniqueOrThrow({ where: { id: current.inventoryId } });
    expect(inventory.availableQuantity).toBeGreaterThanOrEqual(0);
    expect(inventory.reservedQuantity).toBeGreaterThanOrEqual(0);
    const item = await prisma.orderItem.findUniqueOrThrow({ where: { id: current.itemId } });
    if (item.status === 'COMPLETED') {
      expect(inventory.availableQuantity).toBe(0);
    } else {
      expect(['FAILED', 'RETRY_PENDING', 'PENDING', 'PROCESSING']).toContain(item.status);
    }
  });

  it('acks a duplicate message id and a second message id for the same completed item', async () => {
    const { orders } = await createPaidPhysicalOrders(1, 2, 1);
    const current = requireFirst(orders, 'physical order');
    const firstId = randomUUID();
    await worker.processRequested(envelope(current.orderId, current.itemId, firstId));
    await expect(worker.processRequested(envelope(current.orderId, current.itemId, firstId))).resolves.toEqual({
      action: 'ack',
    });
    await expect(worker.processRequested(envelope(current.orderId, current.itemId, randomUUID()))).resolves.toEqual({
      action: 'ack',
    });
    expect(await prisma.inventoryReservation.count({ where: { orderItemId: current.itemId } })).toBe(1);
    expect(await prisma.shipment.count({ where: { orderItemId: current.itemId } })).toBe(1);
    expect(await prisma.orderEvent.count({ where: { orderItemId: current.itemId, eventType: 'ITEM_COMPLETED' } })).toBe(1);
    const inventory = await prisma.inventory.findUniqueOrThrow({ where: { id: current.inventoryId } });
    expect(inventory.availableQuantity).toBe(1);
    expect(inventory.reservedQuantity).toBe(0);
  });

  it('does not confirm or release the same reservation twice', async () => {
    const { orders } = await createPaidPhysicalOrders(1, 2, 1);
    const current = requireFirst(orders, 'physical order');
    await worker.processRequested(envelope(current.orderId, current.itemId));
    const reservation = await prisma.inventoryReservation.findUniqueOrThrow({ where: { orderItemId: current.itemId } });
    await prisma.$transaction(async (tx) => {
      const locked = await inventories.lockReservation(tx, current.itemId);
      expect(locked).toBeTruthy();
      if (!locked) return;
      await inventories.confirmReservation(tx, locked);
    });
    await expect(
      prisma.$transaction((tx) =>
        inventories.releaseReservation(tx, {
          orderId: current.orderId,
          orderItemId: current.itemId,
          correlationId: current.orderId,
        }),
      ),
    ).rejects.toThrow(/Confirmed reservations cannot be released/);
    const inventory = await prisma.inventory.findUniqueOrThrow({ where: { id: current.inventoryId } });
    expect(inventory.reservedQuantity).toBe(0);
    expect(reservation.status).toBe('CONFIRMED');
  });

  it('releases a reserved reservation only once', async () => {
    const { orders } = await createPaidPhysicalOrders(1, 2, 1);
    const current = requireFirst(orders, 'physical order');
    await prisma.inventory.update({
      where: { id: current.inventoryId },
      data: { availableQuantity: 1, reservedQuantity: 1 },
    });
    await prisma.inventoryReservation.create({
      data: {
        inventoryId: current.inventoryId,
        orderItemId: current.itemId,
        quantity: 1,
        status: 'RESERVED',
      },
    });
    await prisma.$transaction((tx) =>
      inventories.releaseReservation(tx, {
        orderId: current.orderId,
        orderItemId: current.itemId,
        correlationId: current.orderId,
      }),
    );
    await prisma.$transaction((tx) =>
      inventories.releaseReservation(tx, {
        orderId: current.orderId,
        orderItemId: current.itemId,
        correlationId: current.orderId,
      }),
    );
    const inventory = await prisma.inventory.findUniqueOrThrow({ where: { id: current.inventoryId } });
    expect(inventory.availableQuantity).toBe(2);
    expect(inventory.reservedQuantity).toBe(0);
    expect(await prisma.orderEvent.count({ where: { orderItemId: current.itemId, eventType: 'INVENTORY_RELEASED' } })).toBe(1);
  });

  it('ignores a stale attempt generation and an expired processing token', async () => {
    const { orders } = await createPaidPhysicalOrders(1, 2, 1);
    const current = requireFirst(orders, 'physical order');
    const claim = await fulfillment.claimItem({
      orderId: current.orderId,
      orderItemId: current.itemId,
      expectedProductType: 'PHYSICAL',
      consumerName: PHYSICAL_FULFILLMENT_CONSUMER_NAME,
      leaseDurationMs: LEASE_MS,
      correlationId: current.orderId,
      expectedAttempts: 0,
    });
    expect(claim.kind).toBe('claimed');
    if (claim.kind !== 'claimed') return;
    await prisma.orderItem.update({
      where: { id: current.itemId },
      data: { processingExpiresAt: new Date(Date.now() - 1000) },
    });
    await expect(
      prisma.$transaction((tx) =>
        fulfillment.completeOwnedItem(tx, {
          orderId: current.orderId,
          orderItemId: current.itemId,
          processingToken: claim.claimed.processingToken,
          consumerName: PHYSICAL_FULFILLMENT_CONSUMER_NAME,
          correlationId: current.orderId,
        }),
      ),
    ).resolves.toBe('ownership-lost');
    await prisma.orderItem.update({
      where: { id: current.itemId },
      data: {
        status: 'PENDING',
        attempts: 1,
        processingToken: null,
        processingExpiresAt: null,
      },
    });
    const stale = await fulfillment.claimItem({
      orderId: current.orderId,
      orderItemId: current.itemId,
      expectedProductType: 'PHYSICAL',
      consumerName: PHYSICAL_FULFILLMENT_CONSUMER_NAME,
      leaseDurationMs: LEASE_MS,
      correlationId: current.orderId,
      expectedAttempts: 0,
    });
    expect(stale.kind).toBe('stale-generation');
  });

  it.each([
    ['afterInventoryDecrement', 'after inventory decrement'],
    ['afterReservationCreate', 'after reservation creation'],
    ['afterShipmentCreate', 'after shipment creation'],
    ['beforeProcessedMessage', 'before processed-message insertion'],
    ['beforeCommit', 'before transaction commit'],
  ] as const)('rolls back fulfillment effects when failing %s', async (hook, _label) => {
    const { orders } = await createPaidPhysicalOrders(1, 2, 1);
    const current = requireFirst(orders, 'physical order');
    physicalFulfillmentTestHooks[hook] = () => {
      throw new Error(`injected failure ${hook}`);
    };
    await expect(worker.processRequested(envelope(current.orderId, current.itemId))).resolves.toEqual({ action: 'ack' });
    const inventory = await prisma.inventory.findUniqueOrThrow({ where: { id: current.inventoryId } });
    expect(inventory.availableQuantity).toBe(2);
    expect(inventory.reservedQuantity).toBe(0);
    expect(await prisma.inventoryReservation.count({ where: { orderItemId: current.itemId } })).toBe(0);
    expect(await prisma.shipment.count({ where: { orderItemId: current.itemId } })).toBe(0);
    expect(await prisma.orderEvent.count({ where: { orderItemId: current.itemId, eventType: 'INVENTORY_RESERVED' } })).toBe(0);
    expect(await prisma.orderEvent.count({ where: { orderItemId: current.itemId, eventType: 'SHIPMENT_CREATED' } })).toBe(0);
    expect(await prisma.orderEvent.count({ where: { orderItemId: current.itemId, eventType: 'ITEM_COMPLETED' } })).toBe(0);
    const item = await prisma.orderItem.findUniqueOrThrow({ where: { id: current.itemId } });
    expect(item.status).toBe('RETRY_PENDING');
  });

  it('recovers an expired physical lease only when physical recovery is enabled', async () => {
    const { orders } = await createPaidPhysicalOrders(1, 2, 1);
    const current = requireFirst(orders, 'physical order');
    await fulfillment.claimItem({
      orderId: current.orderId,
      orderItemId: current.itemId,
      expectedProductType: 'PHYSICAL',
      consumerName: PHYSICAL_FULFILLMENT_CONSUMER_NAME,
      leaseDurationMs: LEASE_MS,
      correlationId: current.orderId,
      expectedAttempts: 0,
    });
    await prisma.orderItem.update({
      where: { id: current.itemId },
      data: { processingExpiresAt: new Date(Date.now() - 1000) },
    });
    const recoverable = await fulfillment.listRecoverableFulfillmentItems(50);
    expect(recoverable.some((row) => row.orderItemId === current.itemId)).toBe(false);
    await expect(fulfillment.recoverExpiredFulfillmentItem(current.orderId, current.itemId, current.orderId)).resolves.toBe(
      'skipped',
    );
  });

  it('finalizes mixed digital, subscription and physical orders', async () => {
    const customer = await prisma.customer.create({ data: { firstName: 'ترکیبی', lastName: 'فیزیکی' } });
    const digital = await prisma.product.create({ data: { name: `d ${randomUUID()}`, type: 'DIGITAL', price: 1000n } });
    const subscription = await prisma.product.create({
      data: { name: `s ${randomUUID()}`, type: 'SUBSCRIPTION', price: 1000n, subscriptionDurationDays: 30 },
    });
    const physical = await prisma.product.create({ data: { name: `p ${randomUUID()}`, type: 'PHYSICAL', price: 1000n } });
    await prisma.inventory.create({ data: { productId: physical.id, availableQuantity: 2, reservedQuantity: 0 } });
    const order = await prisma.order.create({
      data: {
        customerId: customer.id,
        status: 'PAID',
        totalAmount: 3000n,
        idempotencyKey: randomUUID(),
        requestHash: 'e'.repeat(64),
        orderItems: {
          create: [
            { productId: digital.id, productType: 'DIGITAL', quantity: 1, unitPrice: 1000n, totalAmount: 1000n, maxAttempts: 3 },
            {
              productId: subscription.id,
              productType: 'SUBSCRIPTION',
              quantity: 1,
              unitPrice: 1000n,
              totalAmount: 1000n,
              subscriptionDurationDays: 30,
              maxAttempts: 3,
            },
            { productId: physical.id, productType: 'PHYSICAL', quantity: 1, unitPrice: 1000n, totalAmount: 1000n, maxAttempts: 3 },
          ],
        },
      },
      include: { orderItems: true },
    });
    await prisma.payment.create({
      data: { orderId: order.id, amount: 3000n, status: 'SUCCEEDED', reference: `pay_${order.id}`, paidAt: new Date() },
    });
    cleanup.push(async () => {
      const itemIds = order.orderItems.map((item) => item.id);
      await prisma.digitalEntitlement.deleteMany({ where: { orderItemId: { in: itemIds } } });
      await prisma.subscriptionActivation.deleteMany({ where: { orderItemId: { in: itemIds } } });
      await prisma.subscription.deleteMany({ where: { customerId: customer.id } });
      await prisma.shipment.deleteMany({ where: { orderItemId: { in: itemIds } } });
      await prisma.inventoryReservation.deleteMany({ where: { orderItemId: { in: itemIds } } });
      await prisma.orderEvent.deleteMany({ where: { orderId: order.id } });
      await prisma.orderItem.deleteMany({ where: { orderId: order.id } });
      await prisma.payment.deleteMany({ where: { orderId: order.id } });
      await prisma.order.deleteMany({ where: { id: order.id } });
      await prisma.inventory.deleteMany({ where: { productId: physical.id } });
      await prisma.product.deleteMany({ where: { id: { in: [digital.id, subscription.id, physical.id] } } });
      await prisma.customer.deleteMany({ where: { id: customer.id } });
    });

    const digitalItem = requireFirst(order.orderItems.filter((item) => item.productType === 'DIGITAL'), 'digital item');
    const subscriptionItem = requireFirst(
      order.orderItems.filter((item) => item.productType === 'SUBSCRIPTION'),
      'subscription item',
    );
    const physicalItem = requireFirst(order.orderItems.filter((item) => item.productType === 'PHYSICAL'), 'physical item');
    await digitalWorker.processRequested({
      messageId: randomUUID(),
      eventType: 'DIGITAL_FULFILLMENT_REQUESTED',
      version: 1,
      correlationId: order.id,
      occurredAt: new Date().toISOString(),
      payload: { orderId: order.id, orderItemId: digitalItem.id, expectedAttempts: 0 },
    });
    await subscriptionWorker.processRequested({
      messageId: randomUUID(),
      eventType: 'SUBSCRIPTION_FULFILLMENT_REQUESTED',
      version: 1,
      correlationId: order.id,
      occurredAt: new Date().toISOString(),
      payload: { orderId: order.id, orderItemId: subscriptionItem.id, expectedAttempts: 0 },
    });
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe('PROCESSING');
    await worker.processRequested(envelope(order.id, physicalItem.id));
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe('COMPLETED');
  });

  it('marks mixed success and insufficient physical stock as partially failed without terminal regression', async () => {
    const customer = await prisma.customer.create({ data: { firstName: 'جزئی', lastName: 'فیزیکی' } });
    const digital = await prisma.product.create({ data: { name: `d ${randomUUID()}`, type: 'DIGITAL', price: 1000n } });
    const physical = await prisma.product.create({ data: { name: `p ${randomUUID()}`, type: 'PHYSICAL', price: 1000n } });
    await prisma.inventory.create({ data: { productId: physical.id, availableQuantity: 0, reservedQuantity: 0 } });
    const order = await prisma.order.create({
      data: {
        customerId: customer.id,
        status: 'PAID',
        totalAmount: 2000n,
        idempotencyKey: randomUUID(),
        requestHash: 'f'.repeat(64),
        orderItems: {
          create: [
            { productId: digital.id, productType: 'DIGITAL', quantity: 1, unitPrice: 1000n, totalAmount: 1000n, maxAttempts: 3 },
            { productId: physical.id, productType: 'PHYSICAL', quantity: 1, unitPrice: 1000n, totalAmount: 1000n, maxAttempts: 3 },
          ],
        },
      },
      include: { orderItems: true },
    });
    await prisma.payment.create({
      data: { orderId: order.id, amount: 2000n, status: 'SUCCEEDED', reference: `pay_${order.id}`, paidAt: new Date() },
    });
    cleanup.push(async () => {
      const itemIds = order.orderItems.map((item) => item.id);
      await prisma.digitalEntitlement.deleteMany({ where: { orderItemId: { in: itemIds } } });
      await prisma.shipment.deleteMany({ where: { orderItemId: { in: itemIds } } });
      await prisma.inventoryReservation.deleteMany({ where: { orderItemId: { in: itemIds } } });
      await prisma.orderEvent.deleteMany({ where: { orderId: order.id } });
      await prisma.orderItem.deleteMany({ where: { orderId: order.id } });
      await prisma.payment.deleteMany({ where: { orderId: order.id } });
      await prisma.order.deleteMany({ where: { id: order.id } });
      await prisma.inventory.deleteMany({ where: { productId: physical.id } });
      await prisma.product.deleteMany({ where: { id: { in: [digital.id, physical.id] } } });
      await prisma.customer.deleteMany({ where: { id: customer.id } });
    });
    const digitalItem = requireFirst(order.orderItems.filter((item) => item.productType === 'DIGITAL'), 'digital item');
    const physicalItem = requireFirst(order.orderItems.filter((item) => item.productType === 'PHYSICAL'), 'physical item');
    await digitalWorker.processRequested({
      messageId: randomUUID(),
      eventType: 'DIGITAL_FULFILLMENT_REQUESTED',
      version: 1,
      correlationId: order.id,
      occurredAt: new Date().toISOString(),
      payload: { orderId: order.id, orderItemId: digitalItem.id, expectedAttempts: 0 },
    });
    await worker.processRequested(envelope(order.id, physicalItem.id));
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe('PARTIALLY_FAILED');
    await prisma.$transaction((tx) => moduleRef.get(OrderFinalizationService).finalizeLockedOrder(tx, order.id, order.id));
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe('PARTIALLY_FAILED');
  });
});
