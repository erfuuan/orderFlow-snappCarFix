import type { ConfigService } from '@nestjs/config';

export type PaymentSettings = {
  consumerPrefetch: number;
  providerTimeoutMs: number;
  processingLeaseMs: number;
  maxAttempts: number;
  retryDelayMs: number;
  retryMaxAttempts: number;
  recoveryCronExpression: string;
  recoveryBatchSize: number;
  recoveryConcurrency: number;
  reconciliationMaxAttempts: number;
  reconciliationBaseDelayMs: number;
  reconciliationMaxDelayMs: number;
  lockTtlMs: number;
  shutdownTimeoutMs: number;
  simulationSuccessRate: number;
  simulationFailureRate: number;
  simulationTimeoutRate: number;
};

export function readPaymentSettings(config: ConfigService): PaymentSettings {
  return {
    consumerPrefetch: config.getOrThrow<number>('payment.consumerPrefetch'),
    providerTimeoutMs: config.getOrThrow<number>('payment.providerTimeoutMs'),
    processingLeaseMs: config.getOrThrow<number>('payment.processingLeaseMs'),
    maxAttempts: config.getOrThrow<number>('payment.maxAttempts'),
    retryDelayMs: config.getOrThrow<number>('payment.retryDelayMs'),
    retryMaxAttempts: config.getOrThrow<number>('payment.retryMaxAttempts'),
    recoveryCronExpression: config.getOrThrow<string>('payment.recoveryCronExpression'),
    recoveryBatchSize: config.getOrThrow<number>('payment.recoveryBatchSize'),
    recoveryConcurrency: config.getOrThrow<number>('payment.recoveryConcurrency'),
    reconciliationMaxAttempts: config.getOrThrow<number>('payment.reconciliationMaxAttempts'),
    reconciliationBaseDelayMs: config.getOrThrow<number>('payment.reconciliationBaseDelayMs'),
    reconciliationMaxDelayMs: config.getOrThrow<number>('payment.reconciliationMaxDelayMs'),
    lockTtlMs: config.getOrThrow<number>('payment.lockTtlMs'),
    shutdownTimeoutMs: config.getOrThrow<number>('payment.shutdownTimeoutMs'),
    simulationSuccessRate: config.getOrThrow<number>('payment.simulationSuccessRate'),
    simulationFailureRate: config.getOrThrow<number>('payment.simulationFailureRate'),
    simulationTimeoutRate: config.getOrThrow<number>('payment.simulationTimeoutRate'),
  };
}
