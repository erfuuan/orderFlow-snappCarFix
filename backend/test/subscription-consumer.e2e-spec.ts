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
import { OrderEventsService } from '../src/modules/order-events/order-events.service.js';
import { OrderFinalizationService } from '../src/modules/orders/order-finalization.service.js';
import { SubscriptionConsumer } from '../src/modules/subscriptions/subscription-consumer.js';
import { SubscriptionWorkerService } from '../src/modules/subscriptions/subscription-worker.service.js';
import { SubscriptionsService } from '../src/modules/subscriptions/subscriptions.service.js';

describe('Subscription consumer RabbitMQ delivery (e2e)', () => {
  let moduleRef: TestingModule;
  let prisma: PrismaService;
  let producer: RabbitmqProducer;
  let worker: SubscriptionWorkerService;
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
        FulfillmentService,
        SubscriptionsService,
        SubscriptionWorkerService,
      ],
    })
      .setLogger({ log() {}, error() {}, warn() {} })
      .compile();
    await moduleRef.init();
    prisma = moduleRef.get(PrismaService);
    producer = moduleRef.get(RabbitmqProducer);
    worker = moduleRef.get(SubscriptionWorkerService);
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

  it('fulfills a subscription from an isolated RabbitMQ delivery and ignores redelivery after a missing ACK', { timeout: 30_000 }, async () => {
    const customer = await prisma.customer.create({
      data: { firstName: 'مصرف', lastName: 'اشتراک' },
    });
    const product = await prisma.product.create({
      data: {
        name: `اشتراک ${randomUUID()}`,
        type: 'SUBSCRIPTION',
        price: 100000n,
        subscriptionDurationDays: 30,
      },
    });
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
              productType: 'SUBSCRIPTION',
              quantity: 1,
              unitPrice: 100000n,
              totalAmount: 100000n,
              subscriptionDurationDays: 30,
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
    if (!item) throw new Error('Subscription order item was not created');
    cleanup.push(async () => {
      await prisma.subscriptionActivation.deleteMany({ where: { orderItemId: item.id } });
      await prisma.subscription.deleteMany({ where: { customerId: customer.id, productId: product.id } });
      await prisma.orderEvent.deleteMany({ where: { orderId: order.id } });
      await prisma.orderItem.deleteMany({ where: { orderId: order.id } });
      await prisma.payment.deleteMany({ where: { orderId: order.id } });
      await prisma.order.deleteMany({ where: { id: order.id } });
      await prisma.product.deleteMany({ where: { id: product.id } });
      await prisma.customer.deleteMany({ where: { id: customer.id } });
    });

    const messageId = randomUUID();
    const envelope = {
      messageId,
      eventType: 'SUBSCRIPTION_FULFILLMENT_REQUESTED',
      version: 1,
      correlationId: order.id,
      occurredAt: new Date().toISOString(),
      payload: { orderId: order.id, orderItemId: item.id, expectedAttempts: 0 },
    };

    await withBroker(async (_connection, channel) => {
      const consumer = new SubscriptionConsumer(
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
        type: 'SUBSCRIPTION_FULFILLMENT_REQUESTED',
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
        type: 'SUBSCRIPTION_FULFILLMENT_REQUESTED',
      });
      const second = await vi.waitFor(async () => {
        const message = await channel.get(isolated.queue, { noAck: false });
        expect(message).toBeTruthy();
        return message as GetMessage;
      });
      await consumer.handleDelivery(asConsumeMessage(second), channel);
    });

    expect(await prisma.subscriptionActivation.count({ where: { orderItemId: item.id } })).toBe(1);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe('COMPLETED');
    const subscription = await prisma.subscription.findUniqueOrThrow({
      where: { customerId_productId: { customerId: customer.id, productId: product.id } },
    });
    expect(subscription.expiresAt.getTime() - subscription.startsAt.getTime()).toBe(30 * 24 * 60 * 60 * 1000);
  });
});

function asConsumeMessage(message: GetMessage): ConsumeMessage {
  return {
    ...message,
    fields: {
      ...message.fields,
      consumerTag: 'subscription-e2e',
      deliveryTag: message.fields.deliveryTag,
      redelivered: message.fields.redelivered,
      exchange: message.fields.exchange,
      routingKey: message.fields.routingKey,
    },
  };
}
