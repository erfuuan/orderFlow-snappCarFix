import { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { Channel, ConsumeMessage } from 'amqplib';
import type { RabbitmqConsumerHost } from '../../infrastructure/rabbitmq/rabbitmq.consumer-host.js';
import type { RabbitmqProducer } from '../../infrastructure/rabbitmq/rabbitmq.producer.js';
import { SubscriptionConsumer } from './subscription-consumer.js';
import type { SubscriptionWorkerService } from './subscription-worker.service.js';

const settings = {
  fulfillment: {
    consumerPrefetch: 4,
    processingLeaseMs: 30_000,
    maxAttempts: 3,
    retryBaseDelayMs: 5000,
    retryMaxDelayMs: 60_000,
    transportRetryDelayMs: 10_000,
    transportMaxRetries: 2,
    recoveryCronExpression: '*/10 * * * * *',
    recoveryBatchSize: 100,
    recoveryConcurrency: 10,
    lockTtlMs: 15_000,
    shutdownTimeoutMs: 30_000,
  },
  'payment.retryDelayMs': 10_000,
};

const envelope = {
  messageId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  eventType: 'SUBSCRIPTION_FULFILLMENT_REQUESTED',
  version: 1,
  correlationId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
  occurredAt: '2026-12-31T12:00:00.000Z',
  payload: {
    orderId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
    orderItemId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
  },
};

function message(overrides: Partial<ConsumeMessage> = {}, body: unknown = envelope): ConsumeMessage {
  return {
    content: Buffer.from(typeof body === 'string' ? body : JSON.stringify(body)),
    fields: { routingKey: 'fulfillment.subscription.requested' },
    properties: {
      messageId: envelope.messageId,
      correlationId: envelope.correlationId,
      headers: {},
      contentType: 'application/json',
      type: 'SUBSCRIPTION_FULFILLMENT_REQUESTED',
    },
    ...overrides,
  } as ConsumeMessage;
}

describe('SubscriptionConsumer', () => {
  const host = { register: vi.fn(), requeueAfterFailedTransfer: vi.fn().mockResolvedValue(undefined) };
  const producer = { publishBuffer: vi.fn() };
  const worker = {
    workerId: 'worker-1',
    isAcceptingWork: vi.fn(),
    stopAcceptingWork: vi.fn(),
    processRequested: vi.fn(),
  };
  const channel = { ack: vi.fn(), nack: vi.fn() };
  const config = {
    getOrThrow: (key: string) =>
      key === 'fulfillment' ? settings.fulfillment : key === 'payment.retryDelayMs' ? settings['payment.retryDelayMs'] : undefined,
  } as unknown as ConfigService;
  let consumer: SubscriptionConsumer;

  beforeEach(() => {
    vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    vi.clearAllMocks();
    worker.isAcceptingWork.mockReturnValue(true);
    worker.processRequested.mockResolvedValue({ action: 'ack' });
    producer.publishBuffer.mockResolvedValue(undefined);
    consumer = new SubscriptionConsumer(
      host as unknown as RabbitmqConsumerHost,
      producer as unknown as RabbitmqProducer,
      worker as unknown as SubscriptionWorkerService,
      config,
    );
  });

  afterEach(() => vi.restoreAllMocks());

  it('registers a manual-ack quorum consumer', () => {
    expect(host.register).toHaveBeenCalledWith(
      expect.objectContaining({
        queue: 'orderflow.fulfillment.subscription',
        prefetch: 4,
        queueOptions: { durable: true, arguments: { 'x-queue-type': 'quorum' } },
      }),
    );
  });

  it('acks a valid processed message on the delivering channel', async () => {
    const delivery = message();
    await consumer.handleDelivery(delivery, channel as unknown as Channel);
    expect(worker.processRequested).toHaveBeenCalled();
    expect(channel.ack).toHaveBeenCalledWith(delivery);
  });

  it('dead-letters malformed JSON without acknowledging before transfer', async () => {
    const delivery = message({}, '{');
    await consumer.handleDelivery(delivery, channel as unknown as Channel);
    expect(producer.publishBuffer).toHaveBeenCalledWith(
      'orderflow.dlx',
      'fulfillment.subscription.dead',
      delivery.content,
      expect.objectContaining({ messageId: envelope.messageId }),
    );
    expect(channel.ack).toHaveBeenCalledWith(delivery);
  });

  it('does not ack when dead-letter publication fails', async () => {
    producer.publishBuffer.mockRejectedValue(new Error('broker down'));
    const delivery = message({}, 'not-json');
    await consumer.handleDelivery(delivery, channel as unknown as Channel);
    expect(channel.ack).not.toHaveBeenCalled();
    expect(host.requeueAfterFailedTransfer).toHaveBeenCalledWith(channel, delivery, 10_000, 'subscription');
  });

  it('publishes a delayed retry and acks only after confirmation', async () => {
    worker.processRequested.mockResolvedValue({ action: 'retry', reason: 'db down' });
    const delivery = message();
    await consumer.handleDelivery(delivery, channel as unknown as Channel);
    expect(producer.publishBuffer).toHaveBeenCalledWith(
      'orderflow.retry',
      'fulfillment.subscription.retry',
      delivery.content,
      expect.objectContaining({
        messageId: envelope.messageId,
        headers: expect.objectContaining({ 'x-orderflow-retry-count': 1 }),
      }),
    );
    expect(channel.ack).toHaveBeenCalledWith(delivery);
  });

  it('does not ack when retry publication fails', async () => {
    worker.processRequested.mockResolvedValue({ action: 'retry', reason: 'db down' });
    producer.publishBuffer.mockRejectedValue(new Error('confirm failed'));
    const delivery = message();
    await consumer.handleDelivery(delivery, channel as unknown as Channel);
    expect(channel.ack).not.toHaveBeenCalled();
    expect(host.requeueAfterFailedTransfer).toHaveBeenCalledWith(channel, delivery, 10_000, 'subscription');
  });

  it('dead-letters after transport retries are exhausted', async () => {
    worker.processRequested.mockResolvedValue({ action: 'retry', reason: 'db down' });
    const delivery = message();
    delivery.properties.headers = { 'x-orderflow-retry-count': 2 };
    await consumer.handleDelivery(delivery, channel as unknown as Channel);
    expect(producer.publishBuffer).toHaveBeenCalledWith(
      'orderflow.dlx',
      'fulfillment.subscription.dead',
      delivery.content,
      expect.any(Object),
    );
  });

  it('stops accepting work during shutdown', async () => {
    await consumer.onModuleDestroy();
    expect(worker.stopAcceptingWork).toHaveBeenCalled();
    worker.isAcceptingWork.mockReturnValue(false);
    const delivery = message();
    await consumer.handleDelivery(delivery, channel as unknown as Channel);
    expect(channel.nack).toHaveBeenCalledWith(delivery, false, true);
  });
});
