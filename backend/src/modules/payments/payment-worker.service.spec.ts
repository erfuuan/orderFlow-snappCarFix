import { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { RedisService } from '../../infrastructure/redis/redis.service.js';
import type { PaymentRequestedEnvelope } from './payment-message.js';
import type { PaymentProviderService } from './payment-provider.service.js';
import { PaymentWorkerService } from './payment-worker.service.js';
import type { ClaimedPayment, PaymentsService } from './payments.service.js';

const settings: Record<string, number | string> = {
  'payment.consumerPrefetch': 10,
  'payment.providerTimeoutMs': 50,
  'payment.processingLeaseMs': 60_000,
  'payment.maxAttempts': 5,
  'payment.retryDelayMs': 10_000,
  'payment.retryMaxAttempts': 5,
  'payment.recoveryCronExpression': '*/10 * * * * *',
  'payment.recoveryBatchSize': 100,
  'payment.recoveryConcurrency': 10,
  'payment.reconciliationMaxAttempts': 2,
  'payment.reconciliationBaseDelayMs': 10_000,
  'payment.reconciliationMaxDelayMs': 60_000,
  'payment.lockTtlMs': 15_000,
  'payment.shutdownTimeoutMs': 30_000,
  'payment.simulationSuccessRate': 80,
  'payment.simulationFailureRate': 15,
  'payment.simulationTimeoutRate': 5,
};

const envelope: PaymentRequestedEnvelope = {
  messageId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  eventType: 'PAYMENT_REQUESTED',
  version: 1,
  correlationId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
  occurredAt: '2026-12-31T12:00:00.000Z',
  payload: {
    orderId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
    paymentId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
  },
};

function claimed(overrides: Partial<ClaimedPayment> = {}): ClaimedPayment {
  return {
    id: envelope.payload.paymentId,
    orderId: envelope.payload.orderId,
    amount: 1500n,
    status: 'PROCESSING',
    reference: 'pay_cccccccc-cccc-4ccc-8ccc-cccccccccccc',
    attempts: 1,
    reconciliationAttempts: 0,
    failureReason: null,
    paidAt: null,
    processingToken: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
    processingExpiresAt: new Date(Date.now() + 60_000),
    nextRetryAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  };
}

describe('PaymentWorkerService', () => {
  const payments = {
    hasProcessedMessage: vi.fn(),
    loadContext: vi.fn(),
    recordTerminalMessage: vi.fn(),
    claimForCharge: vi.fn(),
    finalizeSuccess: vi.fn(),
    finalizeFailure: vi.fn(),
    persistTimeout: vi.fn(),
    exhaustReconciliation: vi.fn(),
  };
  const provider = { charge: vi.fn(), getPaymentStatus: vi.fn() };
  const redis = { createLock: vi.fn() };
  const config = { getOrThrow: (key: string) => settings[key] } as unknown as ConfigService;
  let worker: PaymentWorkerService;

  beforeEach(() => {
    vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    vi.clearAllMocks();
    payments.hasProcessedMessage.mockResolvedValue(false);
    payments.loadContext.mockResolvedValue({
      payment: { status: 'PENDING', reference: claimed().reference, amount: 1500n },
      order: { id: envelope.payload.orderId, status: 'PENDING' },
    });
    payments.claimForCharge.mockResolvedValue({ kind: 'claimed', claimed: claimed(), previousOrderStatus: 'PENDING' });
    payments.finalizeSuccess.mockResolvedValue('finalized');
    payments.finalizeFailure.mockResolvedValue('finalized');
    payments.persistTimeout.mockResolvedValue('finalized');
    payments.exhaustReconciliation.mockResolvedValue('finalized');
    provider.charge.mockResolvedValue({ status: 'SUCCEEDED' });
    redis.createLock.mockReturnValue({
      acquire: vi.fn().mockResolvedValue({}),
      release: vi.fn().mockResolvedValue(undefined),
    });
    worker = new PaymentWorkerService(
      payments as unknown as PaymentsService,
      provider as unknown as PaymentProviderService,
      redis as unknown as RedisService,
      config,
    );
  });

  afterEach(() => vi.restoreAllMocks());

  it('acks duplicate messages without charging', async () => {
    payments.hasProcessedMessage.mockResolvedValue(true);
    await expect(worker.processRequested(envelope)).resolves.toEqual({ action: 'ack' });
    expect(provider.charge).not.toHaveBeenCalled();
  });

  it('finalizes a successful charge with the persisted reference and amount', async () => {
    await expect(worker.processRequested(envelope)).resolves.toEqual({ action: 'ack' });
    expect(provider.charge).toHaveBeenCalledWith(claimed().reference, 1500n);
    expect(payments.finalizeSuccess).toHaveBeenCalledWith(
      expect.objectContaining({ processingToken: claimed().processingToken, messageId: envelope.messageId }),
    );
  });

  it('finalizes a definitive failure without treating it as a transport error', async () => {
    provider.charge.mockResolvedValue({ status: 'FAILED', reason: 'declined' });
    await expect(worker.processRequested(envelope)).resolves.toEqual({ action: 'ack' });
    expect(payments.finalizeFailure).toHaveBeenCalled();
    expect(payments.finalizeSuccess).not.toHaveBeenCalled();
  });

  it('persists a timeout instead of failing the payment', async () => {
    provider.charge.mockResolvedValue({ status: 'TIMEOUT' });
    await expect(worker.processRequested(envelope)).resolves.toEqual({ action: 'ack' });
    expect(payments.persistTimeout).toHaveBeenCalled();
    expect(payments.finalizeFailure).not.toHaveBeenCalled();
  });

  it('treats a slow provider as a timeout without cancelling the original call', async () => {
    provider.charge.mockImplementation(() => new Promise((resolve) => setTimeout(() => resolve({ status: 'SUCCEEDED' }), 80)));
    await worker.processRequested(envelope);
    expect(payments.persistTimeout).toHaveBeenCalled();
  });

  it('does not finalize after ownership is lost', async () => {
    payments.finalizeSuccess.mockResolvedValue('ownership-lost');
    await expect(worker.processRequested(envelope)).resolves.toEqual({
      action: 'retry',
      reason: 'Payment ownership was lost before finalization',
    });
  });

  it('falls back to PostgreSQL when Redis locking fails', async () => {
    redis.createLock.mockImplementation(() => {
      throw new Error('redis down');
    });
    await expect(worker.processRequested(envelope)).resolves.toEqual({ action: 'ack' });
    expect(payments.claimForCharge).toHaveBeenCalled();
  });

  it('acks exhausted charge attempts without failing the payment', async () => {
    payments.claimForCharge.mockResolvedValue({
      kind: 'attempts-exhausted',
      context: { payment: { attempts: 5, status: 'PENDING' }, order: { id: envelope.payload.orderId, status: 'PENDING' } },
    });
    await expect(worker.processRequested(envelope)).resolves.toEqual({ action: 'ack' });
    expect(provider.charge).not.toHaveBeenCalled();
    expect(payments.finalizeFailure).not.toHaveBeenCalled();
  });

  it('acks terminal payments after recording the new message id', async () => {
    payments.loadContext.mockResolvedValue({
      payment: { status: 'SUCCEEDED' },
      order: { id: envelope.payload.orderId, status: 'PAID' },
    });
    await expect(worker.processRequested(envelope)).resolves.toEqual({ action: 'ack' });
    expect(payments.recordTerminalMessage).toHaveBeenCalledWith(envelope.messageId);
    expect(provider.charge).not.toHaveBeenCalled();
  });

  it('acks delayed payment messages for cancelled orders without charging', async () => {
    payments.loadContext.mockResolvedValue({
      payment: { status: 'CANCELLED' },
      order: { id: envelope.payload.orderId, status: 'CANCELLED' },
    });
    await expect(worker.processRequested(envelope)).resolves.toEqual({ action: 'ack' });
    expect(payments.recordTerminalMessage).toHaveBeenCalledWith(envelope.messageId);
    expect(payments.claimForCharge).not.toHaveBeenCalled();
    expect(provider.charge).not.toHaveBeenCalled();
  });

  it('reconciles a claimed timeout using getPaymentStatus', async () => {
    provider.getPaymentStatus.mockResolvedValue({ status: 'SUCCEEDED' });
    await worker.reconcileClaimed(claimed({ reconciliationAttempts: 1 }), envelope.correlationId);
    expect(provider.getPaymentStatus).toHaveBeenCalledWith(claimed().reference);
    expect(provider.charge).not.toHaveBeenCalled();
    expect(payments.finalizeSuccess).toHaveBeenCalled();
  });

  it('exhausts reconciliation without marking the payment failed', async () => {
    provider.getPaymentStatus.mockResolvedValue({ status: 'TIMEOUT' });
    await worker.reconcileClaimed(claimed({ reconciliationAttempts: 2 }), envelope.correlationId);
    expect(payments.exhaustReconciliation).toHaveBeenCalled();
    expect(payments.finalizeFailure).not.toHaveBeenCalled();
  });
});
