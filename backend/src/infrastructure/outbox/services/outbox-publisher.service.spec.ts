import { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { SchedulerRegistry } from '@nestjs/schedule';
import { RabbitmqPublishError } from '../../rabbitmq/rabbitmq.errors.js';
import type { RabbitmqProducer } from '../../rabbitmq/rabbitmq.producer.js';
import { OutboxStatus } from '../enums/outbox-status.enum.js';
import { OutboxPublisherService } from './outbox-publisher.service.js';
import type { ClaimedOutboxEvent, OutboxService } from './outbox.service.js';

const settings = {
  'outbox.cronExpression': '*/1 * * * * *',
  'outbox.batchSize': 4,
  'outbox.publishConcurrency': 2,
  'outbox.leaseDurationMs': 60_000,
  'outbox.maxAttempts': 3,
  'outbox.retryBaseDelayMs': 1000,
  'outbox.retryMaxDelayMs': 60_000,
  'outbox.publishConfirmTimeoutMs': 5000,
  'outbox.shutdownTimeoutMs': 1000,
};

function claimed(overrides: Partial<ClaimedOutboxEvent> = {}): ClaimedOutboxEvent {
  return {
    id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    eventId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    eventType: 'PAYMENT_REQUESTED',
    aggregateType: 'payment',
    aggregateId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
    payload: {
      orderId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
      paymentId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
    },
    status: OutboxStatus.PROCESSING,
    attempts: 1,
    nextRetryAt: null,
    processingToken: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
    processingExpiresAt: new Date(Date.now() + 60_000),
    publishedAt: null,
    lastError: null,
    createdAt: new Date('2026-12-31T12:00:00.000Z'),
    updatedAt: new Date('2026-12-31T12:00:00.000Z'),
    ...overrides,
  };
}

describe('OutboxPublisherService', () => {
  const outbox = {
    recoverExpiredLeases: vi.fn(),
    claimEligible: vi.fn(),
    hasValidOwnership: vi.fn(),
    markPublished: vi.fn(),
    scheduleRetry: vi.fn(),
    markFailed: vi.fn(),
    collectStats: vi.fn(),
  };
  const producer = { isReady: vi.fn(), publish: vi.fn() };
  const scheduler = {
    addCronJob: vi.fn(),
    doesExist: vi.fn().mockReturnValue(false),
    getCronJob: vi.fn(),
    deleteCronJob: vi.fn(),
  };
  const config = { getOrThrow: (key: string) => settings[key as keyof typeof settings] };
  let publisher: OutboxPublisherService;

  beforeEach(() => {
    vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    vi.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);
    vi.clearAllMocks();
    producer.isReady.mockReturnValue(true);
    producer.publish.mockResolvedValue(undefined);
    outbox.recoverExpiredLeases.mockResolvedValue([]);
    outbox.claimEligible.mockReset();
    outbox.claimEligible.mockResolvedValue([]);
    outbox.hasValidOwnership.mockResolvedValue(true);
    outbox.markPublished.mockResolvedValue(true);
    outbox.scheduleRetry.mockResolvedValue(true);
    outbox.markFailed.mockResolvedValue(true);
    outbox.collectStats.mockResolvedValue({
      pending: 0,
      processing: 0,
      failed: 0,
      published: 1,
      oldestEligiblePendingAgeMs: null,
      publicationLagMs: null,
    });
    publisher = new OutboxPublisherService(
      outbox as unknown as OutboxService,
      producer as unknown as RabbitmqProducer,
      scheduler as unknown as SchedulerRegistry,
      config as unknown as ConfigService,
    );
  });

  afterEach(() => vi.restoreAllMocks());

  it('does not claim events while RabbitMQ is unavailable', async () => {
    producer.isReady.mockReturnValue(false);
    await publisher.publishPendingEvents();
    expect(outbox.claimEligible).not.toHaveBeenCalled();
  });

  it('prevents overlapping cron executions in the same process', async () => {
    let release!: () => void;
    outbox.recoverExpiredLeases.mockReturnValue(new Promise((resolve) => (release = () => resolve([]))));
    const first = publisher.publishPendingEvents();
    const second = publisher.publishPendingEvents();
    await second;
    expect(outbox.recoverExpiredLeases).toHaveBeenCalledTimes(1);
    release();
    await first;
  });

  it('claims events in waves bounded by publish concurrency', async () => {
    outbox.claimEligible
      .mockResolvedValueOnce([
        claimed({ id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1' }),
        claimed({ id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2' }),
      ])
      .mockResolvedValueOnce([
        claimed({ id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3' }),
        claimed({ id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa4' }),
      ]);
    await publisher.publishPendingEvents();
    expect(outbox.claimEligible).toHaveBeenNthCalledWith(1, 2, 3, 60_000);
    expect(outbox.claimEligible).toHaveBeenNthCalledWith(2, 2, 3, 60_000);
    expect(producer.publish).toHaveBeenCalledTimes(4);
  });

  it('publishes a confirmed event and marks it published with the ownership token', async () => {
    const event = claimed();
    outbox.claimEligible.mockResolvedValueOnce([event]).mockResolvedValueOnce([]);
    await publisher.publishPendingEvents();
    expect(producer.publish).toHaveBeenCalledWith(
      'orderflow.events',
      'payment.requested',
      expect.objectContaining({ messageId: event.id, correlationId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc' }),
      expect.objectContaining({ messageId: event.id, correlationId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc' }),
    );
    expect(outbox.markPublished).toHaveBeenCalledWith(event.id, event.processingToken);
  });

  it('schedules a retry for transient publication failures', async () => {
    const event = claimed({ attempts: 1 });
    outbox.claimEligible.mockResolvedValueOnce([event]).mockResolvedValueOnce([]);
    producer.publish.mockRejectedValue(new RabbitmqPublishError('broker unavailable', 'UNAVAILABLE'));
    await publisher.publishPendingEvents();
    expect(outbox.scheduleRetry).toHaveBeenCalled();
    expect(outbox.markFailed).not.toHaveBeenCalled();
  });

  it('marks unsupported events as permanent failures', async () => {
    const event = claimed({ eventType: 'ORDER_CREATED' });
    outbox.claimEligible.mockResolvedValueOnce([event]).mockResolvedValueOnce([]);
    await publisher.publishPendingEvents();
    expect(producer.publish).not.toHaveBeenCalled();
    expect(outbox.markFailed).toHaveBeenCalledWith(event.id, event.processingToken, expect.stringMatching(/Unsupported/));
  });

  it('marks the event failed when attempts are exhausted', async () => {
    const event = claimed({ attempts: 3 });
    outbox.claimEligible.mockResolvedValueOnce([event]).mockResolvedValueOnce([]);
    producer.publish.mockRejectedValue(new RabbitmqPublishError('nacked', 'NACK'));
    await publisher.publishPendingEvents();
    expect(outbox.markFailed).toHaveBeenCalled();
    expect(outbox.scheduleRetry).not.toHaveBeenCalled();
  });

  it('does not overwrite state after ownership is lost', async () => {
    const event = claimed();
    outbox.claimEligible.mockResolvedValueOnce([event]).mockResolvedValueOnce([]);
    outbox.hasValidOwnership.mockResolvedValue(false);
    await publisher.publishPendingEvents();
    expect(producer.publish).not.toHaveBeenCalled();
    expect(outbox.markPublished).not.toHaveBeenCalled();
  });

  it('stops claiming new work during shutdown', async () => {
    await publisher.onModuleDestroy();
    await publisher.publishPendingEvents();
    expect(outbox.claimEligible).not.toHaveBeenCalled();
  });
});
