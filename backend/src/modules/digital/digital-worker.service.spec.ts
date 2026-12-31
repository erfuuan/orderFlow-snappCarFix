import { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { PrismaService } from '../../database/prisma.service.js';
import type { RedisService } from '../../infrastructure/redis/redis.service.js';
import type { DigitalFulfillmentEnvelope } from '../fulfillment/fulfillment-message.js';
import type { FulfillmentService } from '../fulfillment/fulfillment.service.js';
import { DigitalWorkerService } from './digital-worker.service.js';
import type { DigitalService } from './digital.service.js';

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

const envelope: DigitalFulfillmentEnvelope = {
  messageId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  eventType: 'DIGITAL_FULFILLMENT_REQUESTED',
  version: 1,
  correlationId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
  occurredAt: '2026-12-31T12:00:00.000Z',
  payload: {
    orderId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
    orderItemId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
  },
};

describe('DigitalWorkerService', () => {
  const fulfillment = {
    hasProcessedMessage: vi.fn(),
    recordProcessedMessage: vi.fn(),
    loadContext: vi.fn(),
    claimItem: vi.fn(),
    completeOwnedItem: vi.fn(),
    scheduleOwnedRetry: vi.fn(),
    failOwnedItem: vi.fn(),
    lockOrderPaymentAndItem: vi.fn(),
    retryDelayMs: vi.fn().mockReturnValue(5000),
  };
  const digital = {
    createEntitlement: vi.fn(),
    assertCompletedEntitlement: vi.fn(),
  };
  const prisma = { $transaction: vi.fn() };
  const redis = {
    createLock: vi.fn(() => ({
      acquire: vi.fn().mockRejectedValue(new Error('redis down')),
      release: vi.fn(),
    })),
  };
  const config = {
    getOrThrow: (key: string) => (key === 'fulfillment' ? settings.fulfillment : undefined),
  } as unknown as ConfigService;
  let worker: DigitalWorkerService;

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
        productType: 'DIGITAL',
        productId: 'prod',
        status: 'PENDING',
      },
    });
    worker = new DigitalWorkerService(
      prisma as unknown as PrismaService,
      fulfillment as unknown as FulfillmentService,
      digital as unknown as DigitalService,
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
      item: { id: envelope.payload.orderItemId, productType: 'PHYSICAL', productId: 'prod', status: 'PENDING' },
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
    fulfillment.lockOrderPaymentAndItem.mockResolvedValue({
      leaseValid: true,
      item: { status: 'PROCESSING', processingToken: 'token' },
    });
    digital.createEntitlement.mockResolvedValue({ id: 'ent-1' });
    fulfillment.completeOwnedItem.mockResolvedValue('finalized');

    await expect(worker.processRequested(envelope)).resolves.toEqual({ action: 'ack' });
    expect(fulfillment.lockOrderPaymentAndItem).toHaveBeenCalled();
    expect(digital.createEntitlement).toHaveBeenCalled();
    expect(fulfillment.completeOwnedItem).toHaveBeenCalled();
    expect(fulfillment.lockOrderPaymentAndItem.mock.invocationCallOrder[0]).toBeLessThan(
      digital.createEntitlement.mock.invocationCallOrder[0],
    );
  });

  it('retries a transient deadlock without scheduling a business retry', async () => {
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
    prisma.$transaction.mockRejectedValue(new Error('deadlock detected'));
    await expect(worker.processRequested(envelope)).resolves.toEqual({
      action: 'retry',
      reason: 'Transient database conflict during digital fulfillment',
    });
    expect(fulfillment.scheduleOwnedRetry).not.toHaveBeenCalled();
  });

  it('acks a completed item only after verifying the entitlement', async () => {
    fulfillment.loadContext.mockResolvedValue({
      order: { id: envelope.payload.orderId, customerId: 'cust', status: 'COMPLETED' },
      payment: { id: 'pay', status: 'SUCCEEDED' },
      item: {
        id: envelope.payload.orderItemId,
        productType: 'DIGITAL',
        productId: 'prod',
        status: 'COMPLETED',
      },
    });
    digital.assertCompletedEntitlement.mockResolvedValue({ id: 'ent-1' });
    await expect(worker.processRequested(envelope)).resolves.toEqual({ action: 'ack' });
    expect(digital.assertCompletedEntitlement).toHaveBeenCalled();
    expect(fulfillment.claimItem).not.toHaveBeenCalled();
  });
});
