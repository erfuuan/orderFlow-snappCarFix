import { randomUUID } from 'node:crypto';
import { Injectable, Logger, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { describeError } from '../../common/describe-error.js';
import { OrderItemStatus, Prisma, ProductType } from '../../database/generated/client.js';
import { isPrismaUniqueViolation, isTransientDatabaseConflict } from '../../common/prisma-errors.js';
import { PrismaService } from '../../database/prisma.service.js';
import { RedisService } from '../../infrastructure/redis/redis.service.js';
import { readFulfillmentSettings, type FulfillmentSettings } from '../fulfillment/fulfillment.config.js';
import {
  DIGITAL_FULFILLMENT_CONSUMER_NAME,
  FULFILLMENT_LOCK_KEY_PREFIX,
} from '../fulfillment/fulfillment.constants.js';
import type { DigitalFulfillmentEnvelope } from '../fulfillment/fulfillment-message.js';
import {
  FulfillmentService,
  OwnershipLostError,
  sanitizeFulfillmentReason,
  type ClaimedFulfillmentItem,
} from '../fulfillment/fulfillment.service.js';
import { DigitalService, PermanentDigitalFulfillmentError } from './digital.service.js';
import { normalizeFailureReason } from '../../infrastructure/observe/metrics/metrics.constants.js';
import { MetricsService } from '../../infrastructure/observe/metrics/metrics.service.js';
import {
  SPAN_DIGITAL_ENTITLEMENT,
  SPAN_DIGITAL_PROCESS,
  SPAN_FULFILLMENT_CLAIM,
  SPAN_FULFILLMENT_FINALIZE,
} from '../../infrastructure/observe/tracing/tracing.constants.js';
import { recordBusinessOutcome, setWorkerRole, withSpan } from '../../infrastructure/observe/tracing/tracing.service.js';

export type DigitalHandleResult =
  | { action: 'ack' }
  | { action: 'retry'; reason: string }
  | { action: 'dlq'; reason: string; errorCode: string };

@Injectable()
export class DigitalWorkerService {
  private readonly logger = new Logger(DigitalWorkerService.name);
  readonly workerId = randomUUID();
  private readonly settings: FulfillmentSettings;
  private acceptingWork = true;

  constructor(
    private readonly prisma: PrismaService,
    private readonly fulfillment: FulfillmentService,
    private readonly digital: DigitalService,
    private readonly redis: RedisService,
    config: ConfigService,
    @Optional() private readonly metrics?: MetricsService,
  ) {
    this.settings = readFulfillmentSettings(config);
  }

  stopAcceptingWork(): void {
    this.acceptingWork = false;
  }

  isAcceptingWork(): boolean {
    return this.acceptingWork;
  }

  async processRequested(envelope: DigitalFulfillmentEnvelope): Promise<DigitalHandleResult> {
    return withSpan(SPAN_DIGITAL_PROCESS, async (span) => {
      setWorkerRole('digital');
      span.setAttributes({
        'order.id': envelope.payload.orderId,
        'order.item.id': envelope.payload.orderItemId,
        'product.type': ProductType.DIGITAL,
      });
      const result = await this.processRequestedInner(envelope);
      span.setAttribute('messaging.disposition', result.action);
      if (result.action === 'retry' || result.action === 'dlq') {
        span.setAttribute('fulfillment.outcome', result.action);
        recordBusinessOutcome(result.action, { 'fulfillment.outcome': result.action });
      }
      return result;
    });
  }

  private async processRequestedInner(envelope: DigitalFulfillmentEnvelope): Promise<DigitalHandleResult> {
    const started = Date.now();
    const { messageId, correlationId, payload } = envelope;
    const logBase = {
      context: DigitalWorkerService.name,
      workerId: this.workerId,
      messageId,
      correlationId,
      orderId: payload.orderId,
      orderItemId: payload.orderItemId,
      productType: ProductType.DIGITAL,
    };

    try {
      if (await this.fulfillment.hasProcessedMessage(DIGITAL_FULFILLMENT_CONSUMER_NAME, messageId)) {
        this.metrics?.recordRabbitDuplicate('digital');
        recordBusinessOutcome('duplicate', { 'fulfillment.outcome': 'duplicate' });
        this.logger.log({ msg: 'Duplicate digital fulfillment message detected', ...logBase });
        return { action: 'ack' };
      }

      const context = await this.fulfillment.loadContext(payload.orderId, payload.orderItemId);
      if (context === 'missing' || context === 'mismatch') {
        return { action: 'dlq', reason: 'Order item does not belong to the order in the message', errorCode: 'INVALID_RELATIONSHIP' };
      }
      if (context.item.productType !== ProductType.DIGITAL) {
        return { action: 'dlq', reason: `Persisted product type is ${context.item.productType}`, errorCode: 'INVALID_PRODUCT_TYPE' };
      }

      if (context.item.status === OrderItemStatus.COMPLETED) {
        await this.digital.assertCompletedEntitlement(context.item.id, context.order.customerId, context.item.productId);
        await this.fulfillment.recordProcessedMessage(DIGITAL_FULFILLMENT_CONSUMER_NAME, messageId);
        this.logger.log({ msg: 'Digital item already completed', ...logBase, itemStatus: context.item.status });
        return { action: 'ack' };
      }
      if (context.item.status === OrderItemStatus.FAILED || context.item.status === OrderItemStatus.CANCELLED) {
        await this.fulfillment.recordProcessedMessage(DIGITAL_FULFILLMENT_CONSUMER_NAME, messageId);
        return { action: 'ack' };
      }

      return await this.withItemLock(payload.orderItemId, logBase, async () => {
        const claim = await withSpan(SPAN_FULFILLMENT_CLAIM, () =>
          this.fulfillment.claimItem({
            orderId: payload.orderId,
            orderItemId: payload.orderItemId,
            expectedProductType: ProductType.DIGITAL,
            consumerName: DIGITAL_FULFILLMENT_CONSUMER_NAME,
            messageId,
            leaseDurationMs: this.settings.processingLeaseMs,
            correlationId,
            expectedAttempts: envelope.payload.expectedAttempts ?? 0,
          }),
        );

        if (claim.kind === 'already-processed') return { action: 'ack' };
        if (claim.kind === 'missing' || claim.kind === 'invalid-relationship') {
          return {
            action: 'dlq',
            reason: claim.kind === 'missing' ? 'Order or item was not found' : claim.reason,
            errorCode: 'INVALID_RELATIONSHIP',
          };
        }
        if (claim.kind === 'already-completed') {
          await this.digital.assertCompletedEntitlement(
            claim.context.item.id,
            claim.context.order.customerId,
            claim.context.item.productId,
          );
          await this.fulfillment.recordProcessedMessage(DIGITAL_FULFILLMENT_CONSUMER_NAME, messageId);
          return { action: 'ack' };
        }
        if (claim.kind === 'failed' || claim.kind === 'cancelled') {
          await this.fulfillment.recordProcessedMessage(DIGITAL_FULFILLMENT_CONSUMER_NAME, messageId);
          return { action: 'ack' };
        }
        if (claim.kind === 'stale-generation') {
          this.logger.warn({
            msg: 'Stale digital fulfillment generation ignored',
            ...logBase,
            attempts: claim.context.item.attempts,
            expectedAttempts: envelope.payload.expectedAttempts,
            errorCode: 'STALE_GENERATION',
          });
          return { action: 'ack' };
        }
        if (claim.kind === 'processing' || claim.kind === 'retry-pending') {
          this.logger.warn({
            msg: claim.kind === 'processing' ? 'Fulfillment ownership conflict' : 'Digital item is waiting for scheduled retry',
            ...logBase,
            itemStatus: claim.context.item.status,
            errorCode: claim.kind === 'processing' ? 'OWNERSHIP_CONFLICT' : 'RETRY_PENDING',
          });
          // Do not record this delivery yet: an in-flight owner may still commit the same messageId.
          return { action: 'ack' };
        }
        if (claim.kind === 'attempts-exhausted') {
          return { action: 'retry', reason: 'Fulfillment attempts are exhausted but the item is still pending' };
        }
        if (claim.kind === 'payment-not-successful' || claim.kind === 'ineligible') {
          return {
            action: 'dlq',
            reason: claim.kind === 'ineligible' ? claim.reason : 'Payment is not successful',
            errorCode: claim.kind === 'ineligible' ? 'INELIGIBLE_ORDER' : 'PAYMENT_NOT_SUCCESSFUL',
          };
        }

        this.logger.log({
          msg: 'Digital item claimed',
          ...logBase,
          attempts: claim.claimed.attempts,
          maxAttempts: claim.claimed.maxAttempts,
          itemStatus: claim.claimed.status,
        });
        this.metrics?.incFulfillmentActive(ProductType.DIGITAL);
        try {
          return await this.executeClaimed(claim.claimed, envelope, started);
        } finally {
          this.metrics?.decFulfillmentActive(ProductType.DIGITAL);
        }
      });
    } catch (error) {
      if (error instanceof PermanentDigitalFulfillmentError) {
        return { action: 'dlq', reason: error.message, errorCode: error.errorCode };
      }
      this.logger.error({
        msg: 'Digital fulfillment failed',
        ...logBase,
        durationMs: Date.now() - started,
        errorCode: 'TRANSIENT_FAILURE',
        err: describeError(error),
      });
      return { action: 'retry', reason: sanitizeFulfillmentReason(describeError(error)) };
    }
  }

  private async executeClaimed(
    claimed: ClaimedFulfillmentItem,
    envelope: DigitalFulfillmentEnvelope,
    started: number,
  ): Promise<DigitalHandleResult> {
    try {
      const entitlement = await this.completeClaimedWithRetry(claimed, envelope);
      this.metrics?.recordFulfillmentOutcome(ProductType.DIGITAL, 'success', 'none', Math.max(0, (Date.now() - started) / 1000));
      recordBusinessOutcome('success', { 'fulfillment.outcome': 'success' });
      await this.recordTerminalOrder(claimed.orderId);

      this.logger.log({
        msg: 'Digital entitlement granted',
        context: DigitalWorkerService.name,
        workerId: this.workerId,
        messageId: envelope.messageId,
        correlationId: envelope.correlationId,
        orderId: claimed.orderId,
        orderItemId: claimed.id,
        productType: ProductType.DIGITAL,
        attempts: claimed.attempts,
        durationMs: Date.now() - started,
        itemStatus: 'COMPLETED',
        entitlementId: entitlement.id,
      });
      return { action: 'ack' };
    } catch (error) {
      if (isPrismaUniqueViolation(error)) {
        const current = await this.fulfillment.loadContext(claimed.orderId, claimed.id);
        if (current !== 'missing' && current !== 'mismatch' && current.item.status === OrderItemStatus.COMPLETED) {
          await this.digital.assertCompletedEntitlement(claimed.id, current.order.customerId, current.item.productId);
          await this.fulfillment.recordProcessedMessage(DIGITAL_FULFILLMENT_CONSUMER_NAME, envelope.messageId);
          return { action: 'ack' };
        }
      }
      if (isTransientDatabaseConflict(error)) {
        this.logger.warn({
          msg: 'Digital fulfillment hit a transient database conflict',
          context: DigitalWorkerService.name,
          workerId: this.workerId,
          orderId: claimed.orderId,
          orderItemId: claimed.id,
          errorCode: 'TRANSIENT_DB_CONFLICT',
          err: describeError(error),
        });
        return { action: 'retry', reason: 'Transient database conflict during digital fulfillment' };
      }
      if (error instanceof OwnershipLostError) {
        this.logger.warn({
          msg: 'Digital fulfillment ownership lost',
          context: DigitalWorkerService.name,
          workerId: this.workerId,
          orderId: claimed.orderId,
          orderItemId: claimed.id,
          errorCode: 'OWNERSHIP_LOST',
        });
        return { action: 'retry', reason: 'Fulfillment ownership was lost before finalization' };
      }
      if (error instanceof PermanentDigitalFulfillmentError || this.isPermanentPersistenceError(error)) {
        return this.persistFailure(claimed, envelope, error, started);
      }
      return this.persistRetryableFailure(claimed, envelope, error, started);
    }
  }

  private async persistRetryableFailure(
    claimed: ClaimedFulfillmentItem,
    envelope: DigitalFulfillmentEnvelope,
    error: unknown,
    started: number,
  ): Promise<DigitalHandleResult> {
    const reason = sanitizeFulfillmentReason(describeError(error));
    if (claimed.attempts >= claimed.maxAttempts) {
      return this.persistFailure(claimed, envelope, error, started);
    }
    const delayMs = this.fulfillment.retryDelayMs(
      claimed.attempts,
      this.settings.retryBaseDelayMs,
      this.settings.retryMaxDelayMs,
    );
    try {
      const outcome = await this.prisma.$transaction((tx) =>
        this.fulfillment.scheduleOwnedRetry(tx, {
          orderId: claimed.orderId,
          orderItemId: claimed.id,
          processingToken: claimed.processingToken,
          reason,
          retryDelayMs: delayMs,
          consumerName: DIGITAL_FULFILLMENT_CONSUMER_NAME,
          messageId: envelope.messageId,
          correlationId: envelope.correlationId,
        }),
      );
      if (outcome !== 'finalized') {
        return { action: 'retry', reason: 'Fulfillment ownership was lost before retry scheduling' };
      }
      this.metrics?.recordFulfillmentOutcome(ProductType.DIGITAL, 'retry', 'retry', Math.max(0, (Date.now() - started) / 1000));
      this.metrics?.recordRetryScheduled('automatic', ProductType.DIGITAL);
      this.logger.warn({
        msg: 'Digital business retry scheduled',
        context: DigitalWorkerService.name,
        workerId: this.workerId,
        messageId: envelope.messageId,
        orderId: claimed.orderId,
        orderItemId: claimed.id,
        attempts: claimed.attempts,
        durationMs: Date.now() - started,
        itemStatus: 'RETRY_PENDING',
        errorCode: 'BUSINESS_RETRY',
      });
      return { action: 'ack' };
    } catch (persistError) {
      return { action: 'retry', reason: sanitizeFulfillmentReason(describeError(persistError)) };
    }
  }

  private async persistFailure(
    claimed: ClaimedFulfillmentItem,
    envelope: DigitalFulfillmentEnvelope,
    error: unknown,
    started: number,
  ): Promise<DigitalHandleResult> {
    const reason = sanitizeFulfillmentReason(
      error instanceof Error ? error.message : describeError(error),
    );
    try {
      const outcome = await this.prisma.$transaction((tx) =>
        this.fulfillment.failOwnedItem(tx, {
          orderId: claimed.orderId,
          orderItemId: claimed.id,
          processingToken: claimed.processingToken,
          reason,
          consumerName: DIGITAL_FULFILLMENT_CONSUMER_NAME,
          messageId: envelope.messageId,
          correlationId: envelope.correlationId,
        }),
      );
      if (outcome !== 'finalized') {
        return { action: 'retry', reason: 'Fulfillment ownership was lost before failure finalization' };
      }
      this.metrics?.recordFulfillmentOutcome(
        ProductType.DIGITAL,
        'failed',
        normalizeFailureReason(reason, claimed.attempts >= claimed.maxAttempts ? 'exhausted' : 'business_failure'),
        Math.max(0, (Date.now() - started) / 1000),
      );
      if (claimed.attempts >= claimed.maxAttempts) this.metrics?.recordRetryExhausted('automatic', ProductType.DIGITAL);
      await this.recordTerminalOrder(claimed.orderId);
      this.logger.error({
        msg: 'Digital item failed',
        context: DigitalWorkerService.name,
        workerId: this.workerId,
        messageId: envelope.messageId,
        orderId: claimed.orderId,
        orderItemId: claimed.id,
        attempts: claimed.attempts,
        durationMs: Date.now() - started,
        itemStatus: 'FAILED',
        errorCode: error instanceof PermanentDigitalFulfillmentError ? error.errorCode : 'FULFILLMENT_FAILED',
      });
      return { action: 'ack' };
    } catch (persistError) {
      return { action: 'retry', reason: sanitizeFulfillmentReason(describeError(persistError)) };
    }
  }

  private async completeClaimedWithRetry(
    claimed: ClaimedFulfillmentItem,
    envelope: DigitalFulfillmentEnvelope,
  ) {
    let lastError: unknown;
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      try {
        return await this.prisma.$transaction(async (tx) => {
          const locked = await this.fulfillment.lockOrderPaymentAndItem(tx, claimed.orderId, claimed.id);
          if (
            !locked ||
            !locked.leaseValid ||
            locked.item.status !== OrderItemStatus.PROCESSING ||
            locked.item.processingToken !== claimed.processingToken
          ) {
            throw new OwnershipLostError();
          }
          const created = await withSpan(SPAN_DIGITAL_ENTITLEMENT, () =>
            this.digital.createEntitlement(tx, {
              orderId: claimed.orderId,
              orderItemId: claimed.id,
            }),
          );
          const completed = await withSpan(SPAN_FULFILLMENT_FINALIZE, () =>
            this.fulfillment.completeOwnedItem(tx, {
              orderId: claimed.orderId,
              orderItemId: claimed.id,
              processingToken: claimed.processingToken,
              consumerName: DIGITAL_FULFILLMENT_CONSUMER_NAME,
              messageId: envelope.messageId,
              correlationId: envelope.correlationId,
              metadata: { entitlementId: created.id, productType: ProductType.DIGITAL },
            }),
          );
          if (completed !== 'finalized') throw new OwnershipLostError();
          return created;
        });
      } catch (error) {
        lastError = error;
        if (!isTransientDatabaseConflict(error) || attempt === 3) throw error;
      }
    }
    throw lastError;
  }

  private isPermanentPersistenceError(error: unknown): boolean {
    return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2003';
  }

  private async recordTerminalOrder(orderId: string): Promise<void> {
    if (!this.metrics) return;
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      select: { status: true, createdAt: true },
    });
    if (!order) return;
    if (order.status === 'COMPLETED' || order.status === 'FAILED' || order.status === 'PARTIALLY_FAILED') {
      this.metrics?.recordOrderTransition('PROCESSING', order.status, order.createdAt);
    }
  }

  private async withItemLock<T>(
    orderItemId: string,
    logBase: Record<string, unknown>,
    run: () => Promise<T>,
  ): Promise<T> {
    let release: (() => Promise<void>) | undefined;
    try {
      const lock = this.redis.createLock(`${FULFILLMENT_LOCK_KEY_PREFIX}${orderItemId}`, this.settings.lockTtlMs, {
        retryAttempts: 0,
      });
      const handle = await lock.acquire();
      release = async () => {
        await lock.release(handle).catch(() => undefined);
      };
    } catch (error) {
      this.logger.warn({
        msg: 'Redis fulfillment lock fallback',
        ...logBase,
        errorCode: 'REDIS_FALLBACK',
        err: describeError(error),
      });
    }

    try {
      return await run();
    } finally {
      await release?.();
    }
  }
}
