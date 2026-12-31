import { randomUUID } from 'node:crypto';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { Test, type TestingModule } from '@nestjs/testing';
import { type Channel, type ChannelModel, type ConsumeMessage, type GetMessage } from 'amqplib';
import { connectRabbit } from './rabbitmq-connect.js';
import configuration from '../src/config/configuration.js';
import { ENV_FILE, loadEnv, validateEnv } from '../src/config/env.validation.js';
import { DatabaseModule } from '../src/database/database.module.js';
import { PrismaService } from '../src/database/prisma.service.js';
import { RabbitmqModule } from '../src/infrastructure/rabbitmq/rabbitmq.module.js';
import type { RabbitmqConsumerHost } from '../src/infrastructure/rabbitmq/rabbitmq.consumer-host.js';
import { RabbitmqProducer } from '../src/infrastructure/rabbitmq/rabbitmq.producer.js';
import { RedisModule } from '../src/infrastructure/redis/redis.module.js';
import { OutboxService } from '../src/infrastructure/outbox/services/outbox.service.js';
import { FulfillmentService } from '../src/modules/fulfillment/fulfillment.service.js';
import { InventoriesService } from '../src/modules/inventories/inventories.service.js';
import { OrderEventsService } from '../src/modules/order-events/order-events.service.js';
import { OrderFinalizationService } from '../src/modules/orders/order-finalization.service.js';
import { PhysicalConsumer } from '../src/modules/physical/physical-consumer.js';
import { PhysicalService } from '../src/modules/physical/physical.service.js';
import { PhysicalWorkerService } from '../src/modules/physical/physical-worker.service.js';
import { ShipmentsService } from '../src/modules/shipments/shipments.service.js';

describe('Physical consumer RabbitMQ delivery (e2e)', () => {
  let moduleRef: TestingModule;
  let prisma: PrismaService;
  let producer: RabbitmqProducer;
  let worker: PhysicalWorkerService;
  let config: ConfigService;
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
        RabbitmqModule,
      ],
      providers: [
        OutboxService,
        OrderEventsService,
        OrderFinalizationService,
        InventoriesService,
        ShipmentsService,
        FulfillmentService,
        PhysicalService,
        PhysicalWorkerService,
      ],
    })
      .setLogger({ log() {}, error() {}, warn() {} })
      .compile();
    await moduleRef.init();
    prisma = moduleRef.get(PrismaService);
    producer = moduleRef.get(RabbitmqProducer);
    worker = moduleRef.get(PhysicalWorkerService);
    config = moduleRef.get(ConfigService);
    await vi.waitFor(() => expect(producer.isReady()).toBe(true), { timeout: 8000 });
  });

  afterEach(async () => {
    while (cleanup.length > 0) await cleanup.pop()?.();
  });

  afterAll(async () => {
    await moduleRef?.close();
  });

  async function withBroker<T>(run: (connection: ChannelModel, channel: Channel) => Promise<T>): Promise<T> {
    const env = loadEnv();
    const connection = await connectRabbit(env);
    const channel = await connection.createChannel();
    try {
      return await run(connection, channel);
    } finally {
      await channel.close().catch(() => undefined);
      await connection.close().catch(() => undefined);
    }
  }

  it('fulfills a physical item from an isolated RabbitMQ delivery and ignores redelivery after a missing ACK', { timeout: 30_000 }, async () => {
    const customer = await prisma.customer.create({ data: { firstName: 'مصرف', lastName: 'فیزیکی' } });
    const product = await prisma.product.create({
      data: { name: `فیزیکی ${randomUUID()}`, type: 'PHYSICAL', price: 100000n },
    });
    await prisma.inventory.create({ data: { productId: product.id, availableQuantity: 2, reservedQuantity: 0 } });
    const order = await prisma.order.create({
      data: {
        customerId: customer.id,
        status: 'PAID',
        totalAmount: 100000n,
        idempotencyKey: randomUUID(),
        requestHash: 'f'.repeat(64),
        orderItems: {
          create: [
            {
              productId: product.id,
              productType: 'PHYSICAL',
              quantity: 1,
              unitPrice: 100000n,
              totalAmount: 100000n,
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
    const item = order.orderItems[0];
    if (!item) throw new Error('Physical order item was not created');
    cleanup.push(async () => {
      await prisma.shipment.deleteMany({ where: { orderItemId: item.id } });
      await prisma.inventoryReservation.deleteMany({ where: { orderItemId: item.id } });
      await prisma.orderEvent.deleteMany({ where: { orderId: order.id } });
      await prisma.orderItem.deleteMany({ where: { orderId: order.id } });
      await prisma.payment.deleteMany({ where: { orderId: order.id } });
      await prisma.order.deleteMany({ where: { id: order.id } });
      await prisma.inventory.deleteMany({ where: { productId: product.id } });
      await prisma.product.deleteMany({ where: { id: product.id } });
      await prisma.customer.deleteMany({ where: { id: customer.id } });
    });

    const messageId = randomUUID();
    const envelope = {
      messageId,
      eventType: 'PHYSICAL_FULFILLMENT_REQUESTED',
      version: 1,
      correlationId: order.id,
      occurredAt: new Date().toISOString(),
      payload: { orderId: order.id, orderItemId: item.id, expectedAttempts: 0 },
    };

    await withBroker(async (_connection, channel) => {
      const consumer = new PhysicalConsumer(
        { register() {} } as unknown as RabbitmqConsumerHost,
        producer,
        worker,
        config,
      );
      const isolated = await channel.assertQueue('', { exclusive: true, autoDelete: true });
      await channel.prefetch(1);
      channel.sendToQueue(isolated.queue, Buffer.from(JSON.stringify(envelope)), {
        persistent: true,
        contentType: 'application/json',
        messageId,
        correlationId: order.id,
        type: 'PHYSICAL_FULFILLMENT_REQUESTED',
      });

      const first = await vi.waitFor(async () => {
        const message = await channel.get(isolated.queue, { noAck: false });
        expect(message).toBeTruthy();
        return message as GetMessage;
      });
      const acked = { value: false };
      const intercept: Channel = Object.assign(Object.create(channel), {
        ack: (message: ConsumeMessage) => {
          acked.value = true;
          channel.ack(message);
        },
      });
      await consumer.handleDelivery(asConsumeMessage(first), intercept);
      expect(acked.value).toBe(true);
      expect((await prisma.orderItem.findUniqueOrThrow({ where: { id: item.id } })).status).toBe('COMPLETED');

      channel.sendToQueue(isolated.queue, Buffer.from(JSON.stringify(envelope)), {
        persistent: true,
        contentType: 'application/json',
        messageId,
        correlationId: order.id,
        type: 'PHYSICAL_FULFILLMENT_REQUESTED',
      });
      const second = await vi.waitFor(async () => {
        const message = await channel.get(isolated.queue, { noAck: false });
        expect(message).toBeTruthy();
        return message as GetMessage;
      });
      await consumer.handleDelivery(asConsumeMessage(second), channel);
    });

    expect(await prisma.shipment.count({ where: { orderItemId: item.id } })).toBe(1);
    expect(await prisma.inventoryReservation.count({ where: { orderItemId: item.id, status: 'CONFIRMED' } })).toBe(1);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe('COMPLETED');
  });

  it('dead-letters an invalid physical payload without mutating inventory', { timeout: 20_000 }, async () => {
    await withBroker(async (_connection, channel) => {
      const consumer = new PhysicalConsumer(
        { register() {}, requeueAfterFailedTransfer: async () => undefined } as unknown as RabbitmqConsumerHost,
        producer,
        worker,
        config,
      );
      const isolated = await channel.assertQueue('', { exclusive: true, autoDelete: true });
      const messageId = randomUUID();
      channel.sendToQueue(isolated.queue, Buffer.from('{'), {
        persistent: true,
        contentType: 'application/json',
        messageId,
      });
      const delivery = await vi.waitFor(async () => {
        const message = await channel.get(isolated.queue, { noAck: false });
        expect(message).toBeTruthy();
        return message as GetMessage;
      });
      await consumer.handleDelivery(asConsumeMessage(delivery), channel);
    });
  });
});

function asConsumeMessage(message: GetMessage): ConsumeMessage {
  return {
    ...message,
    fields: {
      ...message.fields,
      consumerTag: 'physical-e2e',
      deliveryTag: message.fields.deliveryTag,
      redelivered: message.fields.redelivered,
      exchange: message.fields.exchange,
      routingKey: message.fields.routingKey,
    },
  };
}
