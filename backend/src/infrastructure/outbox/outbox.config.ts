import type { ConfigService } from '@nestjs/config';

export type OutboxSettings = {
  cronExpression: string;
  batchSize: number;
  publishConcurrency: number;
  leaseDurationMs: number;
  maxAttempts: number;
  retryBaseDelayMs: number;
  retryMaxDelayMs: number;
  publishConfirmTimeoutMs: number;
  shutdownTimeoutMs: number;
};

export function readOutboxSettings(config: ConfigService): OutboxSettings {
  return {
    cronExpression: config.getOrThrow<string>('outbox.cronExpression'),
    batchSize: config.getOrThrow<number>('outbox.batchSize'),
    publishConcurrency: config.getOrThrow<number>('outbox.publishConcurrency'),
    leaseDurationMs: config.getOrThrow<number>('outbox.leaseDurationMs'),
    maxAttempts: config.getOrThrow<number>('outbox.maxAttempts'),
    retryBaseDelayMs: config.getOrThrow<number>('outbox.retryBaseDelayMs'),
    retryMaxDelayMs: config.getOrThrow<number>('outbox.retryMaxDelayMs'),
    publishConfirmTimeoutMs: config.getOrThrow<number>('outbox.publishConfirmTimeoutMs'),
    shutdownTimeoutMs: config.getOrThrow<number>('outbox.shutdownTimeoutMs'),
  };
}
