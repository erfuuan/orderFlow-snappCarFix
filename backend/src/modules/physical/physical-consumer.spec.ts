import { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { Channel, ConsumeMessage } from 'amqplib';
import type { RabbitmqConsumerHost } from '../../infrastructure/rabbitmq/rabbitmq.consumer-host.js';
import type { RabbitmqProducer } from '../../infrastructure/rabbitmq/rabbitmq.producer.js';
import { PhysicalConsumer } from './physical-consumer.js';
import type { PhysicalWorkerService } from './physical-worker.service.js';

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
    physicalRecoveryEnabled: false,
  },
  'payment.retryDelayMs': 10_000,
};

const envelope = {
  messageId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  eventType: 'PHYSICAL_FULFILLMENT_REQUESTED',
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
    fields: { routingKey: 'fulfillment.physical.requested' },
    properties: {
      messageId: envelope.messageId,
      correlationId: envelope.correlationId,
      headers: {},
      contentType: 'application/json',
      type: 'PHYSICAL_FULFILLMENT_REQUESTED',
    },
    ...overrides,
  } as ConsumeMessage;
}

describe('PhysicalConsumer', () => {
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
  let consumer: PhysicalConsumer;

  beforeEach(() => {
    vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    vi.clearAllMocks();
    worker.isAcceptingWork.mockReturnValue(true);
    worker.processRequested.mockResolvedValue({ action: 'ack' });
    producer.publishBuffer.mockResolvedValue(undefined);
    consumer = new PhysicalConsumer(
      host as unknown as RabbitmqConsumerHost,
      producer as unknown as RabbitmqProducer,
      worker as unknown as PhysicalWorkerService,
      config,
    );
  });

  afterEach(() => vi.restoreAllMocks());

  it('registers a manual-ack quorum consumer', () => {
    expect(host.register).toHaveBeenCalledWith(
      expect.objectContaining({
        queue: 'orderflow.fulfillment.physical',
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

  it('does not ack when retry publication fails', async () => {
    worker.processRequested.mockResolvedValue({ action: 'retry', reason: 'db down' });
    producer.publishBuffer.mockRejectedValue(new Error('confirm failed'));
    const delivery = message();
    await consumer.handleDelivery(delivery, channel as unknown as Channel);
    expect(channel.ack).not.toHaveBeenCalled();
    expect(host.requeueAfterFailedTransfer).toHaveBeenCalledWith(channel, delivery, 10_000, 'physical');
  });

  it('acks only after a confirmed retry publication that keeps the message id', async () => {
    worker.processRequested.mockResolvedValue({ action: 'retry', reason: 'db down' });
    const delivery = message();
    await consumer.handleDelivery(delivery, channel as unknown as Channel);
    expect(producer.publishBuffer).toHaveBeenCalledWith(
      'orderflow.retry',
      'fulfillment.physical.retry',
      delivery.content,
      expect.objectContaining({
        persistent: true,
        mandatory: true,
        messageId: envelope.messageId,
      }),
    );
    expect(channel.ack).toHaveBeenCalledWith(delivery);
  });

  it('dead-letters an invalid payload after confirmed publication', async () => {
    const delivery = message({}, '{');
    await consumer.handleDelivery(delivery, channel as unknown as Channel);
    expect(producer.publishBuffer).toHaveBeenCalledWith(
      'orderflow.dlx',
      'fulfillment.physical.dead',
      delivery.content,
      expect.objectContaining({
        persistent: true,
        mandatory: true,
        messageId: envelope.messageId,
      }),
    );
    expect(channel.ack).toHaveBeenCalledWith(delivery);
  });
});
