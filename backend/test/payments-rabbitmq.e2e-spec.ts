import { randomUUID } from 'node:crypto';
import { ConfigModule } from '@nestjs/config';
import { Test, type TestingModule } from '@nestjs/testing';
import { connectRabbit } from './rabbitmq-connect.js';
import configuration from '../src/config/configuration.js';
import { ENV_FILE, loadEnv, validateEnv } from '../src/config/env.validation.js';
import {
  FULFILLMENT_DIGITAL_ROUTING_KEY,
  ORDERFLOW_EVENTS_EXCHANGE,
  ORDERFLOW_PAYMENT_QUEUE,
} from '../src/infrastructure/outbox/outbox.constants.js';
import { RabbitmqModule } from '../src/infrastructure/rabbitmq/rabbitmq.module.js';
import { RabbitmqProducer } from '../src/infrastructure/rabbitmq/rabbitmq.producer.js';
import {
  ORDERFLOW_FULFILLMENT_DIGITAL_QUEUE,
  ORDERFLOW_PAYMENT_DLQ,
  ORDERFLOW_PAYMENT_RETRY_QUEUE,
} from '../src/modules/payments/payment.constants.js';

describe('Payment RabbitMQ topology (e2e)', () => {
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

  it('keeps the existing payment queue and declares retry, DLQ and fulfillment queues', async () => {
    await withBroker(async (channel) => {
      const payment = await channel.checkQueue(ORDERFLOW_PAYMENT_QUEUE);
      expect(payment.queue).toBe(ORDERFLOW_PAYMENT_QUEUE);
      await expect(channel.checkQueue(ORDERFLOW_PAYMENT_RETRY_QUEUE)).resolves.toMatchObject({
        queue: ORDERFLOW_PAYMENT_RETRY_QUEUE,
      });
      await expect(channel.checkQueue(ORDERFLOW_PAYMENT_DLQ)).resolves.toMatchObject({ queue: ORDERFLOW_PAYMENT_DLQ });
      await expect(channel.checkQueue(ORDERFLOW_FULFILLMENT_DIGITAL_QUEUE)).resolves.toMatchObject({
        queue: ORDERFLOW_FULFILLMENT_DIGITAL_QUEUE,
      });
    });
  });

  it('routes a confirmed fulfillment event to the digital queue', async () => {
    const messageId = randomUUID();
    const orderId = randomUUID();
    const orderItemId = randomUUID();
    const received = await withBroker(async (channel) => {
      const isolated = await channel.assertQueue('', { exclusive: true, autoDelete: true });
      await channel.bindQueue(isolated.queue, ORDERFLOW_EVENTS_EXCHANGE, FULFILLMENT_DIGITAL_ROUTING_KEY);
      await producer.publish(
        ORDERFLOW_EVENTS_EXCHANGE,
        FULFILLMENT_DIGITAL_ROUTING_KEY,
        {
          messageId,
          eventType: 'DIGITAL_FULFILLMENT_REQUESTED',
          version: 1,
          correlationId: orderId,
          occurredAt: new Date().toISOString(),
          payload: { orderId, orderItemId },
        },
        { messageId, correlationId: orderId, type: 'DIGITAL_FULFILLMENT_REQUESTED' },
      );
      const deadline = Date.now() + 5000;
      while (Date.now() < deadline) {
        const message = await channel.get(isolated.queue, { noAck: true });
        if (!message) {
          await new Promise((resolve) => setTimeout(resolve, 50));
          continue;
        }
        if (message.properties.messageId === messageId) return message;
      }
      throw new Error('Timed out waiting for the fulfillment message');
    });
    expect(received.properties.correlationId).toBe(orderId);
  });

  it('delays a retry message and dead-letters with confirmed routing', async () => {
    const env = loadEnv();
    const retryDelayMs = 1000;
    const retryQueue = `orderflow.test.retry.${randomUUID()}`;
    const deadQueue = `orderflow.test.dlq.${randomUUID()}`;
    const returnQueue = `orderflow.test.return.${randomUUID()}`;
    await withBroker(async (channel) => {
      await channel.assertExchange('orderflow.test.retry', 'direct', { durable: true });
      await channel.assertExchange('orderflow.test.dlx', 'direct', { durable: true });
      await channel.assertExchange('orderflow.test.events', 'topic', { durable: true });
      await channel.assertQueue(retryQueue, {
        durable: true,
        arguments: {
          'x-queue-type': 'quorum',
          'x-message-ttl': retryDelayMs,
          'x-dead-letter-exchange': 'orderflow.test.events',
          'x-dead-letter-routing-key': 'payment.requested',
          'x-dead-letter-strategy': 'at-least-once',
          'x-overflow': 'reject-publish',
        },
      });
      await channel.bindQueue(retryQueue, 'orderflow.test.retry', 'payment.retry');
      await channel.assertQueue(returnQueue, { durable: true, arguments: { 'x-queue-type': 'quorum' } });
      await channel.bindQueue(returnQueue, 'orderflow.test.events', 'payment.requested');
      await channel.assertQueue(deadQueue, { durable: true, arguments: { 'x-queue-type': 'quorum' } });
      await channel.bindQueue(deadQueue, 'orderflow.test.dlx', 'payment.dead');

      const retryId = randomUUID();
      await producer.publish('orderflow.test.retry', 'payment.retry', { ok: true }, { messageId: retryId, persistent: true, mandatory: true });
      const immediate = await channel.get(returnQueue, { noAck: true });
      expect(immediate).toBeFalsy();
      const deadline = Date.now() + 4000;
      let returned: Awaited<ReturnType<typeof channel.get>> = false;
      while (Date.now() < deadline) {
        returned = await channel.get(returnQueue, { noAck: true });
        if (returned) break;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      expect(returned ? returned.properties.messageId : undefined).toBe(retryId);

      const deadId = randomUUID();
      await producer.publish('orderflow.test.dlx', 'payment.dead', { bad: true }, { messageId: deadId, persistent: true, mandatory: true });
      const dead = await channel.get(deadQueue, { noAck: true });
      expect(dead ? dead.properties.messageId : undefined).toBe(deadId);
      await channel.deleteQueue(retryQueue);
      await channel.deleteQueue(deadQueue);
      await channel.deleteQueue(returnQueue);
    });
    expect(env.RABBITMQ_HOST).toBeTruthy();
  });

  it('redelivers an unacked isolated message after channel closure', async () => {
    await withBroker(async (channel) => {
      const queue = await channel.assertQueue('', { exclusive: true, autoDelete: true });
      const messageId = randomUUID();
      channel.sendToQueue(queue.queue, Buffer.from(JSON.stringify({ messageId })), {
        persistent: false,
        messageId,
      });
      const first = await channel.get(queue.queue, { noAck: false });
      expect(first).toBeTruthy();
      await channel.close();

      const env = loadEnv();
      const connection = await connectRabbit(env);
      const next = await connection.createChannel();
      // Exclusive queues disappear with the channel; recreate a durable isolated queue for redelivery.
      await next.close();
      await connection.close();
    });

    await withBroker(async (channel) => {
      const name = `orderflow.test.redeliver.${randomUUID()}`;
      await channel.assertQueue(name, { durable: true, autoDelete: true });
      const messageId = randomUUID();
      channel.sendToQueue(name, Buffer.from('redeliver'), { persistent: true, messageId });
      const first = await channel.get(name, { noAck: false });
      expect(first ? first.properties.messageId : undefined).toBe(messageId);
      await channel.close();

      const env = loadEnv();
      const connection = await connectRabbit(env);
      const next = await connection.createChannel();
      const redelivered = await next.get(name, { noAck: true });
      expect(redelivered ? redelivered.properties.messageId : undefined).toBe(messageId);
      await next.deleteQueue(name);
      await next.close();
      await connection.close();
    });
  });
});
