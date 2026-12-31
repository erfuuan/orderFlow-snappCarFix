import { randomUUID } from 'node:crypto';
import { ConfigModule } from '@nestjs/config';
import { Test, type TestingModule } from '@nestjs/testing';
import { connectRabbit } from './rabbitmq-connect.js';
import configuration from '../src/config/configuration.js';
import { ENV_FILE, loadEnv, validateEnv } from '../src/config/env.validation.js';
import { RabbitmqModule } from '../src/infrastructure/rabbitmq/rabbitmq.module.js';
import { RabbitmqProducer } from '../src/infrastructure/rabbitmq/rabbitmq.producer.js';
import { declareOrderflowTopology } from '../src/infrastructure/rabbitmq/rabbitmq.topology.js';
import {
  ORDERFLOW_FULFILLMENT_DIGITAL_DLQ,
  ORDERFLOW_FULFILLMENT_DIGITAL_RETRY_QUEUE,
} from '../src/modules/fulfillment/fulfillment.constants.js';
import { ORDERFLOW_FULFILLMENT_DIGITAL_QUEUE } from '../src/modules/payments/payment.constants.js';
import { ORDERFLOW_DLX_EXCHANGE, ORDERFLOW_RETRY_EXCHANGE } from '../src/modules/payments/payment.constants.js';

describe('Digital fulfillment RabbitMQ topology (e2e)', () => {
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

  async function withBroker<T>(
    run: (channel: Awaited<ReturnType<Awaited<ReturnType<typeof connectRabbit>>['createChannel']>>) => Promise<T>,
  ) {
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

  it('keeps the existing digital queue and declares retry and dead-letter queues', async () => {
    await withBroker(async (channel) => {
      await declareOrderflowTopology(channel, 10_000, 10_000);
      await expect(channel.checkQueue(ORDERFLOW_FULFILLMENT_DIGITAL_QUEUE)).resolves.toMatchObject({
        queue: ORDERFLOW_FULFILLMENT_DIGITAL_QUEUE,
      });
      await expect(channel.checkQueue(ORDERFLOW_FULFILLMENT_DIGITAL_RETRY_QUEUE)).resolves.toMatchObject({
        queue: ORDERFLOW_FULFILLMENT_DIGITAL_RETRY_QUEUE,
      });
      await expect(channel.checkQueue(ORDERFLOW_FULFILLMENT_DIGITAL_DLQ)).resolves.toMatchObject({
        queue: ORDERFLOW_FULFILLMENT_DIGITAL_DLQ,
      });
    });
  });

  it('redelivers an unacked isolated message and preserves identity', async () => {
    const messageId = randomUUID();
    await withBroker(async (channel) => {
      const isolated = await channel.assertQueue('', { exclusive: true, autoDelete: true });
      channel.sendToQueue(isolated.queue, Buffer.from(JSON.stringify({ messageId })), {
        persistent: true,
        messageId,
      });
      const first = await channel.get(isolated.queue, { noAck: false });
      expect(first).toBeTruthy();
      if (!first) return;
      expect(first.properties.messageId).toBe(messageId);
      channel.nack(first, false, true);
      const second = await vi.waitFor(async () => {
        const message = await channel.get(isolated.queue, { noAck: true });
        expect(message).toBeTruthy();
        return message;
      });
      expect(second && second.properties.messageId).toBe(messageId);
    });
  });

  it('routes isolated retry and dead-letter messages without touching the application digital queue', async () => {
    const retryQueue = `orderflow.test.fulfillment.digital.retry.${randomUUID()}`;
    const dlq = `orderflow.test.fulfillment.digital.dlq.${randomUUID()}`;
    const retryKey = `fulfillment.digital.retry.test.${randomUUID()}`;
    const deadKey = `fulfillment.digital.dead.test.${randomUUID()}`;
    await withBroker(async (channel) => {
      const before = await channel.checkQueue(ORDERFLOW_FULFILLMENT_DIGITAL_QUEUE);
      await channel.assertQueue(retryQueue, { exclusive: true, autoDelete: true });
      await channel.assertQueue(dlq, { exclusive: true, autoDelete: true });
      await channel.bindQueue(retryQueue, ORDERFLOW_RETRY_EXCHANGE, retryKey);
      await channel.bindQueue(dlq, ORDERFLOW_DLX_EXCHANGE, deadKey);

      const messageId = randomUUID();
      await producer.publishBuffer(ORDERFLOW_RETRY_EXCHANGE, retryKey, Buffer.from('retry'), {
        persistent: true,
        mandatory: true,
        messageId,
      });
      await producer.publishBuffer(ORDERFLOW_DLX_EXCHANGE, deadKey, Buffer.from('dead'), {
        persistent: true,
        mandatory: true,
        messageId,
      });

      const retry = await vi.waitFor(async () => {
        const message = await channel.get(retryQueue, { noAck: true });
        expect(message).toBeTruthy();
        return message;
      });
      const dead = await vi.waitFor(async () => {
        const message = await channel.get(dlq, { noAck: true });
        expect(message).toBeTruthy();
        return message;
      });
      expect(retry && retry.properties.messageId).toBe(messageId);
      expect(dead && dead.properties.messageId).toBe(messageId);

      const after = await channel.checkQueue(ORDERFLOW_FULFILLMENT_DIGITAL_QUEUE);
      expect(after.messageCount).toBe(before.messageCount);
    });
  });

  it('does not register a consumer on the shared digital queue during this suite', async () => {
    await withBroker(async (channel) => {
      const queue = await channel.checkQueue(ORDERFLOW_FULFILLMENT_DIGITAL_QUEUE);
      expect(queue.consumerCount).toBe(0);
    });
  });
});
