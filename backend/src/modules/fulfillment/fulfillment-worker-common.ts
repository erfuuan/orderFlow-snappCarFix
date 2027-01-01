import { Logger } from '@nestjs/common';
import { Prisma, ProductType } from '../../database/generated/client.js';
import { PrismaService } from '../../database/prisma.service.js';
import { MetricsService } from '../../infrastructure/observe/metrics/metrics.service.js';
import { RedisService } from '../../infrastructure/redis/redis.service.js';
import type { FulfillmentSettings } from './fulfillment.config.js';
import { FULFILLMENT_LOCK_KEY_PREFIX } from './fulfillment.constants.js';
import { describeError } from '../../common/describe-error.js';
import { elapsedSeconds } from '../../common/time.js';
import { FulfillmentService, sanitizeFulfillmentReason, type ClaimedFulfillmentItem } from './fulfillment.service.js';

type FailureResult = { action: 'ack' } | { action: 'retry'; reason: string };

export function ownershipLost(
  logger: Logger,
  context: string,
  workerId: string,
  claimed: ClaimedFulfillmentItem,
  message: string,
): FailureResult {
  logger.warn({
    msg: message, context, workerId, orderId: claimed.orderId,
    orderItemId: claimed.id, errorCode: 'OWNERSHIP_LOST',
  });
  return { action: 'retry', reason: 'Fulfillment ownership was lost before finalization' };
}

export async function persistFulfillmentFailure(input: {
  prisma: PrismaService;
  fulfillment: FulfillmentService;
  metrics?: MetricsService;
  logger: Logger;
  settings: FulfillmentSettings;
  claimed: ClaimedFulfillmentItem;
  envelope: { messageId: string; correlationId: string };
  error: unknown;
  started: number;
  permanent: boolean;
  consumerName: string;
  productType: ProductType;
  context: string;
  workerId: string;
  retryMessage: string;
  failureMessage: string;
  failureReason?: string;
  failureMetricReason: Parameters<MetricsService['recordFulfillmentOutcome']>[2];
  failureErrorCode: string;
  failureLogFields?: Record<string, unknown>;
}): Promise<FailureResult> {
  const { claimed, envelope } = input;
  const exhausted = claimed.attempts >= claimed.maxAttempts;
  const reason = input.failureReason ?? sanitizeFulfillmentReason(
    input.error instanceof Error ? input.error.message : describeError(input.error),
  );
  const common = {
    orderId: claimed.orderId,
    orderItemId: claimed.id,
    processingToken: claimed.processingToken,
    consumerName: input.consumerName,
    messageId: envelope.messageId,
    correlationId: envelope.correlationId,
  };
  if (!input.permanent && !exhausted) {
    const delayMs = input.fulfillment.retryDelayMs(
      claimed.attempts, input.settings.retryBaseDelayMs, input.settings.retryMaxDelayMs,
    );
    try {
      const outcome = await input.prisma.$transaction((tx) => input.fulfillment.scheduleOwnedRetry(tx, {
        ...common,
        reason: sanitizeFulfillmentReason(describeError(input.error)),
        retryDelayMs: delayMs,
      }));
      if (outcome !== 'finalized') return { action: 'retry', reason: 'Fulfillment ownership was lost before retry scheduling' };
      input.metrics?.recordFulfillmentOutcome(input.productType, 'retry', 'retry', elapsedSeconds(input.started));
      input.metrics?.recordRetryScheduled('automatic', input.productType);
      input.logger.warn({ msg: input.retryMessage, context: input.context, workerId: input.workerId,
        messageId: envelope.messageId, orderId: claimed.orderId, orderItemId: claimed.id,
        attempts: claimed.attempts, durationMs: Date.now() - input.started,
        itemStatus: 'RETRY_PENDING', errorCode: 'BUSINESS_RETRY' });
      return { action: 'ack' };
    } catch (error) {
      return { action: 'retry', reason: sanitizeFulfillmentReason(describeError(error)) };
    }
  }
  try {
    const outcome = await input.prisma.$transaction((tx) => input.fulfillment.failOwnedItem(tx, { ...common, reason }));
    if (outcome !== 'finalized') return { action: 'retry', reason: 'Fulfillment ownership was lost before failure finalization' };
    input.metrics?.recordFulfillmentOutcome(input.productType, 'failed', input.failureMetricReason, elapsedSeconds(input.started));
    if (exhausted) input.metrics?.recordRetryExhausted('automatic', input.productType);
    await recordTerminalOrder(input.prisma, input.metrics, claimed.orderId);
    input.logger.error({ msg: input.failureMessage, context: input.context, workerId: input.workerId,
      messageId: envelope.messageId, orderId: claimed.orderId, orderItemId: claimed.id,
      ...input.failureLogFields, attempts: claimed.attempts, durationMs: Date.now() - input.started,
      itemStatus: 'FAILED', errorCode: input.failureErrorCode });
    return { action: 'ack' };
  } catch (error) {
    return { action: 'retry', reason: sanitizeFulfillmentReason(describeError(error)) };
  }
}

export function isPermanentPersistenceError(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2003';
}

export async function recordTerminalOrder(
  prisma: PrismaService,
  metrics: MetricsService | undefined,
  orderId: string,
): Promise<void> {
  if (!metrics) return;
  const order = await prisma.order.findUnique({ where: { id: orderId }, select: { status: true, createdAt: true } });
  if (!order) return;
  if (order.status === 'COMPLETED' || order.status === 'FAILED' || order.status === 'PARTIALLY_FAILED') {
    metrics.recordOrderTransition('PROCESSING', order.status, order.createdAt);
  }
}

export async function withItemLock<T>(
  redis: RedisService,
  settings: FulfillmentSettings,
  logger: Logger,
  orderItemId: string,
  logBase: Record<string, unknown>,
  run: () => Promise<T>,
): Promise<T> {
  let release: (() => Promise<void>) | undefined;
  try {
    const lock = redis.createLock(`${FULFILLMENT_LOCK_KEY_PREFIX}${orderItemId}`, settings.lockTtlMs, { retryAttempts: 0 });
    const handle = await lock.acquire();
    release = async () => {
      await lock.release(handle).catch(() => undefined);
    };
  } catch (error) {
    logger.warn({ msg: 'Redis fulfillment lock fallback', ...logBase, errorCode: 'REDIS_FALLBACK', err: describeError(error) });
  }
  try {
    return await run();
  } finally {
    await release?.();
  }
}
