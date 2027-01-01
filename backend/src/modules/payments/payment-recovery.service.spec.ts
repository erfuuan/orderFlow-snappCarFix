import { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { SchedulerRegistry } from '@nestjs/schedule';
import { PaymentRecoveryService } from './payment-recovery.service.js';
import type { PaymentWorkerService } from './payment-worker.service.js';
import type { PaymentsService } from './payments.service.js';

const settings: Record<string, number | string> = {
  'payment.consumerPrefetch': 10,
  'payment.providerTimeoutMs': 5000,
  'payment.processingLeaseMs': 60_000,
  'payment.maxAttempts': 5,
  'payment.retryDelayMs': 10_000,
  'payment.retryMaxAttempts': 5,
  'payment.recoveryCronExpression': '*/10 * * * * *',
  'payment.recoveryBatchSize': 4,
  'payment.recoveryConcurrency': 2,
  'payment.reconciliationMaxAttempts': 5,
  'payment.reconciliationBaseDelayMs': 10_000,
  'payment.reconciliationMaxDelayMs': 60_000,
  'payment.lockTtlMs': 15_000,
  'payment.shutdownTimeoutMs': 1000,
  'payment.simulationSuccessRate': 80,
  'payment.simulationFailureRate': 15,
  'payment.simulationTimeoutRate': 5,
};

describe('PaymentRecoveryService', () => {
  const payments = { claimRecoverable: vi.fn(), claimStalePending: vi.fn() };
  const worker = {
    workerId: 'worker-1',
    stopAcceptingWork: vi.fn(),
    reconcileClaimed: vi.fn(),
    processPendingRecovery: vi.fn(),
  };
  const scheduler = {
    addCronJob: vi.fn(),
    doesExist: vi.fn().mockReturnValue(false),
    getCronJob: vi.fn(),
    deleteCronJob: vi.fn(),
  };
  const config = { getOrThrow: (key: string) => settings[key] } as unknown as ConfigService;
  let recovery: PaymentRecoveryService;

  beforeEach(() => {
    vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    vi.clearAllMocks();
    scheduler.doesExist.mockReturnValue(false);
    payments.claimRecoverable.mockResolvedValue([]);
    payments.claimStalePending.mockResolvedValue([]);
    worker.reconcileClaimed.mockResolvedValue(undefined);
    worker.processPendingRecovery.mockResolvedValue(undefined);
    recovery = new PaymentRecoveryService(
      payments as unknown as PaymentsService,
      worker as unknown as PaymentWorkerService,
      scheduler as unknown as SchedulerRegistry,
      config,
    );
  });

  afterEach(() => vi.restoreAllMocks());

  it('refuses a second recovery registration in the same process', () => {
    scheduler.doesExist.mockReturnValue(true);
    expect(() => recovery.onModuleInit()).toThrow(/already registered/);
    expect(scheduler.addCronJob).not.toHaveBeenCalled();
  });

  it('prevents overlapping recovery executions in the same process', async () => {
    let release!: () => void;
    payments.claimRecoverable.mockReturnValue(new Promise((resolve) => (release = () => resolve([]))));
    const first = recovery.recoverPayments();
    const second = recovery.recoverPayments();
    await second;
    expect(payments.claimRecoverable).toHaveBeenCalledTimes(1);
    release();
    await first;
  });

  it('claims recoverable payments in waves bounded by recovery concurrency', async () => {
    payments.claimRecoverable
      .mockResolvedValueOnce([{ id: '1', orderId: 'o1' }, { id: '2', orderId: 'o2' }])
      .mockResolvedValueOnce([{ id: '3', orderId: 'o3' }, { id: '4', orderId: 'o4' }]);
    await recovery.recoverPayments();
    expect(payments.claimRecoverable).toHaveBeenNthCalledWith(1, 2, 60_000, 5);
    expect(payments.claimRecoverable).toHaveBeenNthCalledWith(2, 2, 60_000, 5);
    expect(worker.reconcileClaimed).toHaveBeenCalledTimes(4);
  });

  it('bounds stale pending recovery concurrency and the total batch budget', async () => {
    payments.claimRecoverable.mockResolvedValueOnce([{ id: '1', orderId: 'o1' }]).mockResolvedValue([]);
    payments.claimStalePending.mockResolvedValueOnce([
      { paymentId: '2', orderId: 'o2' }, { paymentId: '3', orderId: 'o3' },
      { paymentId: '4', orderId: 'o4' },
    ]);
    let active = 0;
    let peak = 0;
    const releases: Array<() => void> = [];
    worker.processPendingRecovery.mockImplementation(() => {
      active += 1;
      peak = Math.max(peak, active);
      return new Promise<void>((resolve) => releases.push(() => { active -= 1; resolve(); }));
    });
    const batch = recovery.recoverPayments();
    await vi.waitFor(() => expect(releases).toHaveLength(2));
    expect(peak).toBe(2);
    releases.splice(0).forEach((release) => release());
    await vi.waitFor(() => expect(releases).toHaveLength(1));
    releases.splice(0).forEach((release) => release());
    await batch;
    expect(payments.claimStalePending).toHaveBeenCalledWith(3, 60_000);
    expect(worker.processPendingRecovery).toHaveBeenCalledTimes(3);
    expect(peak).toBe(2);
  });

  it('stops stale pending recovery between waves during shutdown', async () => {
    payments.claimStalePending.mockResolvedValueOnce([
      { paymentId: '1', orderId: 'o1' }, { paymentId: '2', orderId: 'o2' },
      { paymentId: '3', orderId: 'o3' },
    ]);
    const releases: Array<() => void> = [];
    worker.processPendingRecovery.mockImplementation(() => new Promise<void>((resolve) => { releases.push(resolve); }));
    const batch = recovery.recoverPayments();
    await vi.waitFor(() => expect(worker.processPendingRecovery).toHaveBeenCalledTimes(2));
    const shutdown = recovery.onModuleDestroy();
    releases.forEach((release) => release());
    await Promise.all([batch, shutdown]);
    expect(worker.processPendingRecovery).toHaveBeenCalledTimes(2);
  });

  it('does not claim new recovery work after shutdown starts', async () => {
    await recovery.onModuleDestroy();
    await recovery.recoverPayments();
    expect(payments.claimRecoverable).not.toHaveBeenCalled();
  });

  it('waits for an active batch during shutdown', async () => {
    let release!: () => void;
    payments.claimRecoverable.mockReturnValue(new Promise((resolve) => { release = () => resolve([]); }));
    const batch = recovery.recoverPayments();
    let stopped = false;
    const shutdown = recovery.onModuleDestroy().then(() => { stopped = true; });
    await Promise.resolve();
    expect(stopped).toBe(false);
    expect(worker.stopAcceptingWork).toHaveBeenCalledOnce();
    release();
    await Promise.all([batch, shutdown]);
    expect(stopped).toBe(true);
  });

  it('honors the shutdown timeout for a stalled batch', async () => {
    payments.claimRecoverable.mockReturnValue(new Promise(() => undefined));
    void recovery.recoverPayments();
    const started = Date.now();
    await recovery.onModuleDestroy();
    expect(Date.now() - started).toBeGreaterThanOrEqual(900);
    expect(payments.claimStalePending).not.toHaveBeenCalled();
  });
});
