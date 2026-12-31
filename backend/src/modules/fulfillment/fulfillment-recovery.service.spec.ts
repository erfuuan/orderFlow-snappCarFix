import { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { SchedulerRegistry } from '@nestjs/schedule';
import { FulfillmentRecoveryService } from './fulfillment-recovery.service.js';
import type { FulfillmentService } from './fulfillment.service.js';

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
    recoveryBatchSize: 4,
    recoveryConcurrency: 2,
    lockTtlMs: 15_000,
    shutdownTimeoutMs: 1000,
  },
};

describe('FulfillmentRecoveryService', () => {
  const fulfillment = {
    listRecoverableFulfillmentItems: vi.fn(),
    recoverExpiredFulfillmentItem: vi.fn(),
    recoverStalePendingFulfillmentItem: vi.fn(),
    dispatchDueFulfillmentRetry: vi.fn(),
  };
  const scheduler = {
    addCronJob: vi.fn(),
    doesExist: vi.fn().mockReturnValue(false),
    getCronJob: vi.fn(),
    deleteCronJob: vi.fn(),
  };
  const config = {
    getOrThrow: (key: string) => (key === 'fulfillment' ? settings.fulfillment : undefined),
  } as unknown as ConfigService;
  let service: FulfillmentRecoveryService;

  beforeEach(() => {
    vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    vi.clearAllMocks();
    scheduler.doesExist.mockReturnValue(false);
    fulfillment.listRecoverableFulfillmentItems.mockResolvedValue([]);
    service = new FulfillmentRecoveryService(
      fulfillment as unknown as FulfillmentService,
      scheduler as unknown as SchedulerRegistry,
      config,
    );
  });

  afterEach(() => vi.restoreAllMocks());

  it('refuses a second recovery registration in the same process', () => {
    scheduler.doesExist.mockReturnValue(true);
    expect(() => service.onModuleInit()).toThrow(/already registered/);
    expect(scheduler.addCronJob).not.toHaveBeenCalled();
  });

  it('skips overlapping cron executions', async () => {
    let release!: () => void;
    fulfillment.listRecoverableFulfillmentItems.mockImplementation(
      () =>
        new Promise((resolve) => {
          release = () => resolve([]);
        }),
    );
    const first = service.recoverFulfillment();
    await service.recoverFulfillment();
    expect(fulfillment.listRecoverableFulfillmentItems).toHaveBeenCalledTimes(1);
    release();
    await first;
  });

  it('recovers expired digital items and dispatches due retries', async () => {
    fulfillment.listRecoverableFulfillmentItems.mockResolvedValue([
      { orderId: 'o1', orderItemId: 'i1', productType: 'DIGITAL', kind: 'expired' },
      { orderId: 'o2', orderItemId: 'i2', productType: 'SUBSCRIPTION', kind: 'retry' },
    ]);
    fulfillment.recoverExpiredFulfillmentItem.mockResolvedValue('recovered');
    fulfillment.dispatchDueFulfillmentRetry.mockResolvedValue('dispatched');
    await service.recoverFulfillment();
    expect(fulfillment.recoverExpiredFulfillmentItem).toHaveBeenCalledWith('o1', 'i1', 'o1');
    expect(fulfillment.dispatchDueFulfillmentRetry).toHaveBeenCalledWith('o2', 'i2', 'o2');
  });

  it('recovers stale pending items', async () => {
    fulfillment.listRecoverableFulfillmentItems.mockResolvedValue([
      { orderId: 'o3', orderItemId: 'i3', productType: 'DIGITAL', kind: 'pending' },
    ]);
    fulfillment.recoverStalePendingFulfillmentItem.mockResolvedValue('recovered');
    await service.recoverFulfillment();
    expect(fulfillment.recoverStalePendingFulfillmentItem).toHaveBeenCalledWith('o3', 'i3', 'o3');
  });
});
