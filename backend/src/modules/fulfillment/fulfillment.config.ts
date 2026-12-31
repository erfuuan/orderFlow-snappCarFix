import type { ConfigService } from '@nestjs/config';

export type FulfillmentSettings = {
  consumerPrefetch: number;
  processingLeaseMs: number;
  maxAttempts: number;
  retryBaseDelayMs: number;
  retryMaxDelayMs: number;
  transportRetryDelayMs: number;
  transportMaxRetries: number;
  recoveryCronExpression: string;
  recoveryBatchSize: number;
  recoveryConcurrency: number;
  lockTtlMs: number;
  shutdownTimeoutMs: number;
  physicalRecoveryEnabled: boolean;
};

/** Reads the validated fulfillment block from `backend/src/config/configuration.ts`. */
export function readFulfillmentSettings(config: ConfigService): FulfillmentSettings {
  return config.getOrThrow<FulfillmentSettings>('fulfillment');
}
