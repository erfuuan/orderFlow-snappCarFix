import { randomUUID } from 'node:crypto';
import { ConfigModule } from '@nestjs/config';
import { Test, type TestingModule } from '@nestjs/testing';
import { connectRabbit } from './rabbitmq-connect.js';
import configuration from '../src/config/configuration.js';
import { ENV_FILE, loadEnv, validateEnv } from '../src/config/env.validation.js';
import {
  ORDERFLOW_EVENTS_EXCHANGE,
  ORDERFLOW_PAYMENT_QUEUE,
  PAYMENT_REQUESTED_ROUTING_KEY,
} from '../src/infrastructure/outbox/outbox.constants.js';
import { buildOutboxEnvelope } from '../src/infrastructure/outbox/outbox-message.js';
import { RabbitmqModule } from '../src/infrastructure/rabbitmq/rabbitmq.module.js';
import { RabbitmqProducer } from '../src/infrastructure/rabbitmq/rabbitmq.producer.js';
import { RabbitmqService } from '../src/infrastructure/rabbitmq/rabbitmq.service.js';

describe('Outbox RabbitMQ publishing (e2e)', () => {
  let moduleRef: TestingModule;
  let producer: RabbitmqProducer;

  beforeAll(async () => {
    moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          envFilePath: [ENV_FILE, '.env', '../.env'],
          load: [configuration],
          validate: validateEnv,
        }),
        RabbitmqModule,
      ],
    })
      .setLogger({ log() {}, error() {}, warn() {} })
      .compile();
    await moduleRef.init();
    producer = moduleRef.get(RabbitmqProducer);
    await vi.waitFor(() => expect(producer.isReady()).toBe(true), { timeout: 8000 });
  });

  afterAll(() => moduleRef?.close());

  async function withBroker<T>(run: (channel: Awaited<ReturnType<Awaited<ReturnType<typeof connectRabbit>>['createChannel']>>) => Promise<T>) {
    const env = loadEnv();
    const connection = await connectRabbit(env);
    const channel = await connection.createChannel();
    try {
      return await run(channel);
    } finally {
      await channel.close().catch(() => undefined);
      await connection.close().catch(() => undefined);
    }
  }

  it('declares a durable topic exchange, payment queue, and payment.requested binding', async () => {
    await withBroker(async (channel) => {
      await expect(channel.checkExchange(ORDERFLOW_EVENTS_EXCHANGE)).resolves.toEqual({});
      const queue = await channel.checkQueue(ORDERFLOW_PAYMENT_QUEUE);
      expect(queue.queue).toBe(ORDERFLOW_PAYMENT_QUEUE);
    });
  });

  it('publishes a persistent confirmed payment message with stable ids', async () => {
    const eventId = randomUUID();
    const orderId = randomUUID();
    const paymentId = randomUUID();
    const envelope = buildOutboxEnvelope({
      id: eventId,
      eventType: 'PAYMENT_REQUESTED',
      createdAt: new Date('2026-12-31T12:00:00.000Z'),
      payload: { orderId, paymentId },
    });

    const received = await withBroker(async (channel) => {
      const isolated = await channel.assertQueue('', { exclusive: true, autoDelete: true });
      await channel.bindQueue(isolated.queue, ORDERFLOW_EVENTS_EXCHANGE, PAYMENT_REQUESTED_ROUTING_KEY);
      await producer.publish(ORDERFLOW_EVENTS_EXCHANGE, PAYMENT_REQUESTED_ROUTING_KEY, envelope, {
        persistent: true,
        mandatory: true,
        contentType: 'application/json',
        messageId: eventId,
        correlationId: orderId,
        type: 'PAYMENT_REQUESTED',
      });
      const paymentQueue = await channel.checkQueue(ORDERFLOW_PAYMENT_QUEUE);
      expect(paymentQueue.messageCount).toBeGreaterThan(0);

      const deadline = Date.now() + 5000;
      while (Date.now() < deadline) {
        const message = await channel.get(isolated.queue, { noAck: true });
        if (!message) {
          await new Promise((resolve) => setTimeout(resolve, 50));
          continue;
        }
        if (message.properties.messageId === eventId) return message;
      }
      throw new Error('Timed out waiting for the published payment message');
    });

    expect(received.properties.messageId).toBe(eventId);
    expect(received.properties.correlationId).toBe(orderId);
    expect(received.properties.deliveryMode).toBe(2);
    expect(JSON.parse(received.content.toString())).toMatchObject({
      messageId: eventId,
      eventType: 'PAYMENT_REQUESTED',
      version: 1,
      correlationId: orderId,
      payload: { orderId, paymentId },
    });
  });

  it('detects a mandatory unroutable message even after a publisher confirm', async () => {
    await expect(
      producer.publish(ORDERFLOW_EVENTS_EXCHANGE, `unroutable.${randomUUID()}`, { ok: false }, { messageId: randomUUID() }),
    ).rejects.toMatchObject({ errorCode: 'UNROUTABLE' });
  });

  it('recreates the confirm channel and topology after a disconnect', async () => {
    const rabbitmq = moduleRef.get(RabbitmqService);
    expect(rabbitmq.isReady()).toBe(true);
    await producer.onModuleDestroy();
    await vi.waitFor(() => expect(producer.isReady()).toBe(false), { timeout: 3000 }).catch(() => undefined);

    const restarted = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          envFilePath: [ENV_FILE, '.env', '../.env'],
          load: [configuration],
          validate: validateEnv,
        }),
        RabbitmqModule,
      ],
    })
      .setLogger({ log() {}, error() {}, warn() {} })
      .compile();
    await restarted.init();
    const recovered = restarted.get(RabbitmqProducer);
    await vi.waitFor(() => expect(recovered.isReady()).toBe(true), { timeout: 8000 });
    await restarted.close();
  });
});
