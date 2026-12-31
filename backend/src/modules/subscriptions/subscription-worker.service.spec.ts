import { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { PrismaService } from '../../database/prisma.service.js';
import type { RedisService } from '../../infrastructure/redis/redis.service.js';
import type { SubscriptionFulfillmentEnvelope } from '../fulfillment/fulfillment-message.js';
import type { FulfillmentService } from '../fulfillment/fulfillment.service.js';
import { SubscriptionWorkerService } from './subscription-worker.service.js';
import type { SubscriptionsService } from './subscriptions.service.js';

const settings = {
  fulfillment: {
    consumerPrefetch: 20,
    processingLeaseMs: 30_000,
    maxAttempts: 3,
    retryBaseDelayMs: 5000,
    retryMaxDelayMs: 60_000,
    transportRetryDelayMs: 10_000,
    transportMaxRetries: 5,
    recoveryCronExpression: '*/10 * * * * *',
    recoveryBatchSize: 100,
    recoveryConcurrency: 10,
    lockTtlMs: 15_000,
    shutdownTimeoutMs: 30_000,
  },
};

const envelope: SubscriptionFulfillmentEnvelope = {
  messageId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  eventType: 'SUBSCRIPTION_FULFILLMENT_REQUESTED',
  version: 1,
  correlationId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
  occurredAt: '2026-12-31T12:00:00.000Z',
  payload: {
    orderId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
    orderItemId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
    expectedAttempts: 0,
  },
};

describe('SubscriptionWorkerService', () => {
  const fulfillment = {
    hasProcessedMessage: vi.fn(),
    recordProcessedMessage: vi.fn(),
    loadContext: vi.fn(),
    claimItem: vi.fn(),
    completeOwnedItem: vi.fn(),
    scheduleOwnedRetry: vi.fn(),
    failOwnedItem: vi.fn(),
    retryDelayMs: vi.fn().mockReturnValue(5000),
  };
  const subscriptions = {
    applyPurchase: vi.fn(),
    assertCompletedActivation: vi.fn(),
  };
  const prisma = { $transaction: vi.fn(), orderItem: { findUnique: vi.fn() } };
  const redis = {
    createLock: vi.fn(() => ({
      acquire: vi.fn().mockRejectedValue(new Error('redis down')),
      release: vi.fn(),
    })),
  };
  const config = {
    getOrThrow: (key: string) => (key === 'fulfillment' ? settings.fulfillment : undefined),
  } as unknown as ConfigService;
  let worker: SubscriptionWorkerService;

  beforeEach(() => {
    vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    vi.clearAllMocks();
    fulfillment.hasProcessedMessage.mockResolvedValue(false);
    fulfillment.loadContext.mockResolvedValue({
      order: { id: envelope.payload.orderId, customerId: 'cust', status: 'PAID' },
      payment: { id: 'pay', status: 'SUCCEEDED' },
      item: {
        id: envelope.payload.orderItemId,
        productType: 'SUBSCRIPTION',
        productId: 'prod',
        status: 'PENDING',
      },
    });
    worker = new SubscriptionWorkerService(
      prisma as unknown as PrismaService,
      fulfillment as unknown as FulfillmentService,
      subscriptions as unknown as SubscriptionsService,
      redis as unknown as RedisService,
      config,
    );
  });

  afterEach(() => vi.restoreAllMocks());

  it('acks duplicate messages without claiming', async () => {
    fulfillment.hasProcessedMessage.mockResolvedValue(true);
    await expect(worker.processRequested(envelope)).resolves.toEqual({ action: 'ack' });
    expect(fulfillment.claimItem).not.toHaveBeenCalled();
  });

  it('dead-letters an invalid product type from PostgreSQL', async () => {
    fulfillment.loadContext.mockResolvedValue({
      order: { id: envelope.payload.orderId, customerId: 'cust', status: 'PAID' },
      payment: { id: 'pay', status: 'SUCCEEDED' },
      item: { id: envelope.payload.orderItemId, productType: 'DIGITAL', productId: 'prod', status: 'PENDING' },
    });
    await expect(worker.processRequested(envelope)).resolves.toMatchObject({ action: 'dlq', errorCode: 'INVALID_PRODUCT_TYPE' });
  });

  it('falls back to PostgreSQL when Redis is unavailable and completes a claimed item', async () => {
    fulfillment.claimItem.mockResolvedValue({
      kind: 'claimed',
      previousOrderStatus: 'PAID',
      claimed: {
        id: envelope.payload.orderItemId,
        orderId: envelope.payload.orderId,
        processingToken: 'token',
        attempts: 1,
        maxAttempts: 3,
        status: 'PROCESSING',
      },
    });
    prisma.$transaction.mockImplementation(async (run: (tx: object) => unknown) => run({}));
    subscriptions.applyPurchase.mockResolvedValue({
      subscriptionId: 'sub-1',
      subscriptionActivationId: 'act-1',
      activationType: 'INITIAL_ACTIVATION',
      durationDays: 30,
      previousExpiresAt: null,
      newExpiresAt: new Date('2027-01-30T00:00:00.000Z'),
      customerId: 'cust',
      productId: 'prod',
      alreadyApplied: false,
    });
    fulfillment.completeOwnedItem.mockResolvedValue('finalized');

    await expect(worker.processRequested(envelope)).resolves.toEqual({ action: 'ack' });
    expect(subscriptions.applyPurchase).toHaveBeenCalled();
    expect(fulfillment.completeOwnedItem).toHaveBeenCalled();
  });

  it('acks a stale generation without claiming a later attempt', async () => {
    fulfillment.claimItem.mockResolvedValue({
      kind: 'stale-generation',
      context: { item: { attempts: 1, status: 'PENDING' } },
    });
    await expect(worker.processRequested(envelope)).resolves.toEqual({ action: 'ack' });
    expect(subscriptions.applyPurchase).not.toHaveBeenCalled();
  });

  it('schedules a business retry after a retryable claimed failure', async () => {
    fulfillment.claimItem.mockResolvedValue({
      kind: 'claimed',
      previousOrderStatus: 'PAID',
      claimed: {
        id: envelope.payload.orderItemId,
        orderId: envelope.payload.orderId,
        processingToken: 'token',
        attempts: 1,
        maxAttempts: 3,
        status: 'PROCESSING',
      },
    });
    prisma.$transaction
      .mockRejectedValueOnce(new Error('temporary database outage'))
      .mockImplementationOnce(async (run: (tx: object) => unknown) => run({}));
    fulfillment.scheduleOwnedRetry.mockResolvedValue('finalized');

    await expect(worker.processRequested(envelope)).resolves.toEqual({ action: 'ack' });
    expect(fulfillment.scheduleOwnedRetry).toHaveBeenCalled();
    expect(fulfillment.failOwnedItem).not.toHaveBeenCalled();
  });

  it('fails a claimed item after business attempts are exhausted', async () => {
    fulfillment.claimItem.mockResolvedValue({
      kind: 'claimed',
      previousOrderStatus: 'PAID',
      claimed: {
        id: envelope.payload.orderItemId,
        orderId: envelope.payload.orderId,
        processingToken: 'token',
        attempts: 3,
        maxAttempts: 3,
        status: 'PROCESSING',
      },
    });
    prisma.$transaction
      .mockRejectedValueOnce(new Error('temporary database outage'))
      .mockImplementationOnce(async (run: (tx: object) => unknown) => run({}));
    fulfillment.failOwnedItem.mockResolvedValue('finalized');

    await expect(worker.processRequested(envelope)).resolves.toEqual({ action: 'ack' });
    expect(fulfillment.failOwnedItem).toHaveBeenCalled();
    expect(fulfillment.scheduleOwnedRetry).not.toHaveBeenCalled();
  });

  it('acks a completed item only after verifying the activation', async () => {
    fulfillment.loadContext.mockResolvedValue({
      order: { id: envelope.payload.orderId, customerId: 'cust', status: 'COMPLETED' },
      payment: { id: 'pay', status: 'SUCCEEDED' },
      item: {
        id: envelope.payload.orderItemId,
        productType: 'SUBSCRIPTION',
        productId: 'prod',
        status: 'COMPLETED',
      },
    });
    prisma.orderItem.findUnique.mockResolvedValue({ subscriptionDurationDays: 30 });
    subscriptions.assertCompletedActivation.mockResolvedValue({ id: 'act-1' });
    await expect(worker.processRequested(envelope)).resolves.toEqual({ action: 'ack' });
    expect(subscriptions.assertCompletedActivation).toHaveBeenCalled();
    expect(fulfillment.claimItem).not.toHaveBeenCalled();
  });
});
