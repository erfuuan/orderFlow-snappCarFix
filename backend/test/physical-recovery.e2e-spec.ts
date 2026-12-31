import { randomUUID } from 'node:crypto';
import { ConfigModule } from '@nestjs/config';
import { Test, type TestingModule } from '@nestjs/testing';
import configuration from '../src/config/configuration.js';
import { ENV_FILE, validateEnv } from '../src/config/env.validation.js';
import { DatabaseModule } from '../src/database/database.module.js';
import { PrismaService } from '../src/database/prisma.service.js';
import { OutboxService } from '../src/infrastructure/outbox/services/outbox.service.js';
import { PHYSICAL_FULFILLMENT_CONSUMER_NAME } from '../src/modules/fulfillment/fulfillment.constants.js';
import { FulfillmentService } from '../src/modules/fulfillment/fulfillment.service.js';
import { InventoriesService } from '../src/modules/inventories/inventories.service.js';
import { OrderEventsService } from '../src/modules/order-events/order-events.service.js';
import { OrderFinalizationService } from '../src/modules/orders/order-finalization.service.js';
import { ShipmentsService } from '../src/modules/shipments/shipments.service.js';

function requireFirst<T>(rows: T[], label: string): T {
  const row = rows[0];
  if (row === undefined) throw new Error(`Missing ${label}`);
  return row;
}

describe('Physical fulfillment recovery (e2e)', () => {
  let moduleRef: TestingModule;
  let prisma: PrismaService;
  let fulfillment: FulfillmentService;
  const cleanup: Array<() => Promise<void>> = [];
  const previous = process.env.PHYSICAL_RECOVERY_ENABLED;

  beforeAll(async () => {
    process.env.PHYSICAL_RECOVERY_ENABLED = 'true';
    moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          envFilePath: [ENV_FILE, '.env', '../.env'],
          load: [configuration],
          validate: validateEnv,
        }),
        DatabaseModule,
      ],
      providers: [
        OutboxService,
        OrderEventsService,
        OrderFinalizationService,
        InventoriesService,
        ShipmentsService,
        FulfillmentService,
      ],
    })
      .setLogger({ log() {}, error() {}, warn() {} })
      .compile();
    await moduleRef.init();
    prisma = moduleRef.get(PrismaService);
    fulfillment = moduleRef.get(FulfillmentService);
  });

  afterEach(async () => {
    while (cleanup.length > 0) await cleanup.pop()?.();
  });

  afterAll(async () => {
    if (previous === undefined) delete process.env.PHYSICAL_RECOVERY_ENABLED;
    else process.env.PHYSICAL_RECOVERY_ENABLED = previous;
    await moduleRef?.close();
  });

  async function createClaimedPhysical(attempts = 1, maxAttempts = 3) {
    const customer = await prisma.customer.create({ data: { firstName: 'بازیابی', lastName: 'فیزیکی' } });
    const product = await prisma.product.create({
      data: { name: `فیزیکی ${randomUUID()}`, type: 'PHYSICAL', price: 1000n },
    });
    const inventory = await prisma.inventory.create({
      data: { productId: product.id, availableQuantity: 1, reservedQuantity: 1 },
    });
    const order = await prisma.order.create({
      data: {
        customerId: customer.id,
        status: 'PROCESSING',
        totalAmount: 1000n,
        idempotencyKey: randomUUID(),
        requestHash: 'a'.repeat(64),
        orderItems: {
          create: [
            {
              productId: product.id,
              productType: 'PHYSICAL',
              quantity: 1,
              unitPrice: 1000n,
              totalAmount: 1000n,
              status: 'PROCESSING',
              attempts,
              maxAttempts,
              processingToken: randomUUID(),
              processingExpiresAt: new Date(Date.now() - 1000),
            },
          ],
        },
      },
      include: { orderItems: true },
    });
    await prisma.payment.create({
      data: { orderId: order.id, amount: 1000n, status: 'SUCCEEDED', reference: `pay_${order.id}`, paidAt: new Date() },
    });
    const item = requireFirst(order.orderItems, 'physical item');
    await prisma.inventoryReservation.create({
      data: { inventoryId: inventory.id, orderItemId: item.id, quantity: 1, status: 'RESERVED' },
    });
    cleanup.push(async () => {
      await prisma.inventoryReservation.deleteMany({ where: { orderItemId: item.id } });
      await prisma.outboxEvent.deleteMany({ where: { aggregateId: item.id } });
      await prisma.orderEvent.deleteMany({ where: { orderId: order.id } });
      await prisma.orderItem.deleteMany({ where: { orderId: order.id } });
      await prisma.payment.deleteMany({ where: { orderId: order.id } });
      await prisma.order.deleteMany({ where: { id: order.id } });
      await prisma.inventory.deleteMany({ where: { id: inventory.id } });
      await prisma.product.deleteMany({ where: { id: product.id } });
      await prisma.customer.deleteMany({ where: { id: customer.id } });
    });
    return { order, item, inventory };
  }

  it('recovers an expired physical lease, releases reserved stock and can exhaust retries', async () => {
    const claimed = await createClaimedPhysical(1, 3);
    await expect(fulfillment.recoverExpiredFulfillmentItem(claimed.order.id, claimed.item.id, claimed.order.id)).resolves.toBe(
      'recovered',
    );
    expect((await prisma.orderItem.findUniqueOrThrow({ where: { id: claimed.item.id } })).status).toBe('RETRY_PENDING');
    expect((await prisma.inventory.findUniqueOrThrow({ where: { id: claimed.inventory.id } })).availableQuantity).toBe(2);
    expect((await prisma.inventoryReservation.findUniqueOrThrow({ where: { orderItemId: claimed.item.id } })).status).toBe(
      'RELEASED',
    );

    await prisma.orderItem.update({
      where: { id: claimed.item.id },
      data: { nextRetryAt: new Date(Date.now() - 1000) },
    });
    await expect(fulfillment.dispatchDueFulfillmentRetry(claimed.order.id, claimed.item.id, claimed.order.id)).resolves.toBe(
      'dispatched',
    );
    expect((await prisma.orderItem.findUniqueOrThrow({ where: { id: claimed.item.id } })).status).toBe('PENDING');
    expect(
      await prisma.outboxEvent.count({
        where: { aggregateId: claimed.item.id, eventType: 'PHYSICAL_FULFILLMENT_REQUESTED' },
      }),
    ).toBe(1);

    const exhausted = await createClaimedPhysical(3, 3);
    await expect(
      fulfillment.recoverExpiredFulfillmentItem(exhausted.order.id, exhausted.item.id, exhausted.order.id),
    ).resolves.toBe('recovered');
    expect((await prisma.orderItem.findUniqueOrThrow({ where: { id: exhausted.item.id } })).status).toBe('FAILED');
    expect((await prisma.order.findUniqueOrThrow({ where: { id: exhausted.order.id } })).status).toBe('FAILED');
  });

  it('protects a newer processing generation from a stale worker completion', async () => {
    const claimed = await createClaimedPhysical(1, 3);
    const staleToken = claimed.item.processingToken;
    if (!staleToken) throw new Error('Missing processing token');
    await fulfillment.recoverExpiredFulfillmentItem(claimed.order.id, claimed.item.id, claimed.order.id);
    await prisma.orderItem.update({
      where: { id: claimed.item.id },
      data: { nextRetryAt: new Date(Date.now() - 1000) },
    });
    await fulfillment.dispatchDueFulfillmentRetry(claimed.order.id, claimed.item.id, claimed.order.id);
    const next = await fulfillment.claimItem({
      orderId: claimed.order.id,
      orderItemId: claimed.item.id,
      expectedProductType: 'PHYSICAL',
      consumerName: PHYSICAL_FULFILLMENT_CONSUMER_NAME,
      leaseDurationMs: 30_000,
      correlationId: claimed.order.id,
      expectedAttempts: 1,
    });
    expect(next.kind).toBe('claimed');
    await expect(
      prisma.$transaction((tx) =>
        fulfillment.completeOwnedItem(tx, {
          orderId: claimed.order.id,
          orderItemId: claimed.item.id,
          processingToken: staleToken,
          consumerName: PHYSICAL_FULFILLMENT_CONSUMER_NAME,
          correlationId: claimed.order.id,
        }),
      ),
    ).resolves.toBe('ownership-lost');
  });
});
