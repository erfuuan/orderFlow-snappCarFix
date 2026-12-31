import { randomUUID } from 'node:crypto';
import { Injectable, Logger, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { describeError } from '../../common/describe-error.js';
import { OrderItemStatus, Prisma, ProductType } from '../../database/generated/client.js';
import { isPrismaUniqueViolation } from '../../common/prisma-errors.js';
import { PrismaService } from '../../database/prisma.service.js';
import { RedisService } from '../../infrastructure/redis/redis.service.js';
import { readFulfillmentSettings, type FulfillmentSettings } from '../fulfillment/fulfillment.config.js';
import {
  FULFILLMENT_LOCK_KEY_PREFIX,
  SUBSCRIPTION_FULFILLMENT_CONSUMER_NAME,
} from '../fulfillment/fulfillment.constants.js';
import type { SubscriptionFulfillmentEnvelope } from '../fulfillment/fulfillment-message.js';
import {
  FulfillmentService,
  OwnershipLostError,
  sanitizeFulfillmentReason,
  type ClaimedFulfillmentItem,
} from '../fulfillment/fulfillment.service.js';
import {
  PermanentSubscriptionFulfillmentError,
  SubscriptionsService,
} from './subscriptions.service.js';
import { normalizeFailureReason } from '../../infrastructure/observe/metrics/metrics.constants.js';
import { MetricsService } from '../../infrastructure/observe/metrics/metrics.service.js';
import {
  SPAN_FULFILLMENT_CLAIM,
  SPAN_FULFILLMENT_FINALIZE,
  SPAN_SUBSCRIPTION_ACTIVATE,
  SPAN_SUBSCRIPTION_PROCESS,
} from '../../infrastructure/observe/tracing/tracing.constants.js';
import { recordBusinessOutcome, setWorkerRole, withSpan } from '../../infrastructure/observe/tracing/tracing.service.js';

export type SubscriptionHandleResult =
  | { action: 'ack' }
  | { action: 'retry'; reason: string }
  | { action: 'dlq'; reason: string; errorCode: string };

@Injectable()
export class SubscriptionWorkerService {
  private readonly logger = new Logger(SubscriptionWorkerService.name);
  readonly workerId = randomUUID();
  private readonly settings: FulfillmentSettings;
  private acceptingWork = true;

  constructor(
    private readonly prisma: PrismaService,
    private readonly fulfillment: FulfillmentService,
    private readonly subscriptions: SubscriptionsService,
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

  async processRequested(envelope: SubscriptionFulfillmentEnvelope): Promise<SubscriptionHandleResult> {
    return withSpan(SPAN_SUBSCRIPTION_PROCESS, async (span) => {
      setWorkerRole('subscription');
      span.setAttributes({
        'order.id': envelope.payload.orderId,
        'order.item.id': envelope.payload.orderItemId,
        'product.type': ProductType.SUBSCRIPTION,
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

  private async processRequestedInner(envelope: SubscriptionFulfillmentEnvelope): Promise<SubscriptionHandleResult> {
    const started = Date.now();
    const { messageId, correlationId, payload } = envelope;
    const logBase = {
      context: SubscriptionWorkerService.name,
      workerId: this.workerId,
      messageId,
      correlationId,
      orderId: payload.orderId,
      orderItemId: payload.orderItemId,
      productType: ProductType.SUBSCRIPTION,
    };

    try {
      if (await this.fulfillment.hasProcessedMessage(SUBSCRIPTION_FULFILLMENT_CONSUMER_NAME, messageId)) {
        this.metrics?.recordRabbitDuplicate('subscription');
        recordBusinessOutcome('duplicate', { 'fulfillment.outcome': 'duplicate' });
        this.logger.log({ msg: 'Duplicate subscription fulfillment message detected', ...logBase });
        return { action: 'ack' };
      }

      const context = await this.fulfillment.loadContext(payload.orderId, payload.orderItemId);
      if (context === 'missing' || context === 'mismatch') {
        return { action: 'dlq', reason: 'Order item does not belong to the order in the message', errorCode: 'INVALID_RELATIONSHIP' };
      }
      if (context.item.productType !== ProductType.SUBSCRIPTION) {
        return { action: 'dlq', reason: `Persisted product type is ${context.item.productType}`, errorCode: 'INVALID_PRODUCT_TYPE' };
      }

      if (context.item.status === OrderItemStatus.COMPLETED) {
        const item = await this.prisma.orderItem.findUnique({
          where: { id: context.item.id },
          select: { subscriptionDurationDays: true },
        });
        await this.subscriptions.assertCompletedActivation(
          context.item.id,
          context.order.customerId,
          context.item.productId,
          item?.subscriptionDurationDays ?? null,
        );
        await this.fulfillment.recordProcessedMessage(SUBSCRIPTION_FULFILLMENT_CONSUMER_NAME, messageId);
        this.logger.log({ msg: 'Subscription item already completed', ...logBase, itemStatus: context.item.status });
        return { action: 'ack' };
      }
      if (context.item.status === OrderItemStatus.FAILED || context.item.status === OrderItemStatus.CANCELLED) {
        await this.fulfillment.recordProcessedMessage(SUBSCRIPTION_FULFILLMENT_CONSUMER_NAME, messageId);
        return { action: 'ack' };
      }

      return await this.withItemLock(payload.orderItemId, logBase, async () => {
        const claim = await withSpan(SPAN_FULFILLMENT_CLAIM, () =>
          this.fulfillment.claimItem({
            orderId: payload.orderId,
            orderItemId: payload.orderItemId,
            expectedProductType: ProductType.SUBSCRIPTION,
            consumerName: SUBSCRIPTION_FULFILLMENT_CONSUMER_NAME,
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
          const item = await this.prisma.orderItem.findUnique({
            where: { id: claim.context.item.id },
            select: { subscriptionDurationDays: true },
          });
          await this.subscriptions.assertCompletedActivation(
            claim.context.item.id,
            claim.context.order.customerId,
            claim.context.item.productId,
            item?.subscriptionDurationDays ?? null,
          );
          await this.fulfillment.recordProcessedMessage(SUBSCRIPTION_FULFILLMENT_CONSUMER_NAME, messageId);
          return { action: 'ack' };
        }
        if (claim.kind === 'failed' || claim.kind === 'cancelled') {
          await this.fulfillment.recordProcessedMessage(SUBSCRIPTION_FULFILLMENT_CONSUMER_NAME, messageId);
          return { action: 'ack' };
        }
        if (claim.kind === 'stale-generation') {
          this.logger.warn({
            msg: 'Stale subscription fulfillment generation ignored',
            ...logBase,
            attempts: claim.context.item.attempts,
            expectedAttempts: envelope.payload.expectedAttempts ?? 0,
            errorCode: 'STALE_GENERATION',
          });
          return { action: 'ack' };
        }
        if (claim.kind === 'processing' || claim.kind === 'retry-pending') {
          this.logger.warn({
            msg:
              claim.kind === 'processing'
                ? 'Fulfillment ownership conflict'
                : 'Subscription item is waiting for scheduled retry',
            ...logBase,
            itemStatus: claim.context.item.status,
            errorCode: claim.kind === 'processing' ? 'OWNERSHIP_CONFLICT' : 'RETRY_PENDING',
          });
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
          msg: 'Subscription item claimed',
          ...logBase,
          attempts: claim.claimed.attempts,
          maxAttempts: claim.claimed.maxAttempts,
          itemStatus: claim.claimed.status,
        });
        this.metrics?.incFulfillmentActive(ProductType.SUBSCRIPTION);
        try {
          return await this.executeClaimed(claim.claimed, envelope, started);
        } finally {
          this.metrics?.decFulfillmentActive(ProductType.SUBSCRIPTION);
        }
      });
    } catch (error) {
      if (error instanceof PermanentSubscriptionFulfillmentError) {
        return { action: 'dlq', reason: error.message, errorCode: error.errorCode };
      }
      this.logger.error({
        msg: 'Subscription fulfillment failed',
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
    envelope: SubscriptionFulfillmentEnvelope,
    started: number,
  ): Promise<SubscriptionHandleResult> {
    try {
      const applied = await this.prisma.$transaction(async (tx) => {
        const purchase = await withSpan(SPAN_SUBSCRIPTION_ACTIVATE, () =>
          this.subscriptions.applyPurchase(tx, {
            orderId: claimed.orderId,
            orderItemId: claimed.id,
            processingToken: claimed.processingToken,
          }),
        );
        const completed = await withSpan(SPAN_FULFILLMENT_FINALIZE, () =>
          this.fulfillment.completeOwnedItem(tx, {
            orderId: claimed.orderId,
            orderItemId: claimed.id,
            processingToken: claimed.processingToken,
            consumerName: SUBSCRIPTION_FULFILLMENT_CONSUMER_NAME,
            messageId: envelope.messageId,
            correlationId: envelope.correlationId,
            metadata: {
              productType: ProductType.SUBSCRIPTION,
              subscriptionId: purchase.subscriptionId,
              subscriptionActivationId: purchase.subscriptionActivationId,
              activationType: purchase.activationType,
              durationDays: purchase.durationDays,
              previousExpiresAt: purchase.previousExpiresAt?.toISOString() ?? null,
              newExpiresAt: purchase.newExpiresAt.toISOString(),
            },
          }),
        );
        if (completed !== 'finalized') throw new OwnershipLostError();
        return purchase;
      });

      this.metrics?.recordFulfillmentOutcome(ProductType.SUBSCRIPTION, 'success', 'none', Math.max(0, (Date.now() - started) / 1000));
      recordBusinessOutcome('success', { 'fulfillment.outcome': 'success' });
      await this.recordTerminalOrder(claimed.orderId);

      const eventName =
        applied.activationType === 'INITIAL_ACTIVATION'
          ? 'Initial subscription activated'
          : applied.activationType === 'REACTIVATION'
            ? 'Expired subscription reactivated'
            : 'Existing subscription extended';
      this.logger.log({
        msg: applied.alreadyApplied ? 'Subscription activation already exists' : eventName,
        context: SubscriptionWorkerService.name,
        workerId: this.workerId,
        messageId: envelope.messageId,
        correlationId: envelope.correlationId,
        orderId: claimed.orderId,
        orderItemId: claimed.id,
        customerId: applied.customerId,
        productId: applied.productId,
        subscriptionId: applied.subscriptionId,
        subscriptionActivationId: applied.subscriptionActivationId,
        durationDays: applied.durationDays,
        activationType: applied.activationType,
        previousExpiresAt: applied.previousExpiresAt?.toISOString() ?? null,
        newExpiresAt: applied.newExpiresAt.toISOString(),
        productType: ProductType.SUBSCRIPTION,
        attempts: claimed.attempts,
        durationMs: Date.now() - started,
        itemStatus: 'COMPLETED',
      });
      return { action: 'ack' };
    } catch (error) {
      if (isPrismaUniqueViolation(error)) {
        const current = await this.fulfillment.loadContext(claimed.orderId, claimed.id);
        if (current !== 'missing' && current !== 'mismatch' && current.item.status === OrderItemStatus.COMPLETED) {
          const item = await this.prisma.orderItem.findUnique({
            where: { id: claimed.id },
            select: { subscriptionDurationDays: true },
          });
          await this.subscriptions.assertCompletedActivation(
            claimed.id,
            current.order.customerId,
            current.item.productId,
            item?.subscriptionDurationDays ?? null,
          );
          await this.fulfillment.recordProcessedMessage(SUBSCRIPTION_FULFILLMENT_CONSUMER_NAME, envelope.messageId);
          return { action: 'ack' };
        }
      }
      if (error instanceof OwnershipLostError) {
        this.logger.warn({
          msg: 'Subscription fulfillment ownership lost',
          context: SubscriptionWorkerService.name,
          workerId: this.workerId,
          orderId: claimed.orderId,
          orderItemId: claimed.id,
          errorCode: 'OWNERSHIP_LOST',
        });
        return { action: 'retry', reason: 'Fulfillment ownership was lost before finalization' };
      }
      if (error instanceof PermanentSubscriptionFulfillmentError || this.isPermanentPersistenceError(error)) {
        return this.persistFailure(claimed, envelope, error, started);
      }
      return this.persistRetryableFailure(claimed, envelope, error, started);
    }
  }

  private async persistRetryableFailure(
    claimed: ClaimedFulfillmentItem,
    envelope: SubscriptionFulfillmentEnvelope,
    error: unknown,
    started: number,
  ): Promise<SubscriptionHandleResult> {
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
          consumerName: SUBSCRIPTION_FULFILLMENT_CONSUMER_NAME,
          messageId: envelope.messageId,
          correlationId: envelope.correlationId,
        }),
      );
      if (outcome !== 'finalized') {
        return { action: 'retry', reason: 'Fulfillment ownership was lost before retry scheduling' };
      }
      this.metrics?.recordFulfillmentOutcome(ProductType.SUBSCRIPTION, 'retry', 'retry', Math.max(0, (Date.now() - started) / 1000));
      this.metrics?.recordRetryScheduled('automatic', ProductType.SUBSCRIPTION);
      this.logger.warn({
        msg: 'Subscription business retry scheduled',
        context: SubscriptionWorkerService.name,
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
    envelope: SubscriptionFulfillmentEnvelope,
    error: unknown,
    started: number,
  ): Promise<SubscriptionHandleResult> {
    const reason = sanitizeFulfillmentReason(error instanceof Error ? error.message : describeError(error));
    try {
      const outcome = await this.prisma.$transaction((tx) =>
        this.fulfillment.failOwnedItem(tx, {
          orderId: claimed.orderId,
          orderItemId: claimed.id,
          processingToken: claimed.processingToken,
          reason,
          consumerName: SUBSCRIPTION_FULFILLMENT_CONSUMER_NAME,
          messageId: envelope.messageId,
          correlationId: envelope.correlationId,
        }),
      );
      if (outcome !== 'finalized') {
        return { action: 'retry', reason: 'Fulfillment ownership was lost before failure finalization' };
      }
      this.metrics?.recordFulfillmentOutcome(
        ProductType.SUBSCRIPTION,
        'failed',
        normalizeFailureReason(reason, claimed.attempts >= claimed.maxAttempts ? 'exhausted' : 'business_failure'),
        Math.max(0, (Date.now() - started) / 1000),
      );
      if (claimed.attempts >= claimed.maxAttempts) this.metrics?.recordRetryExhausted('automatic', ProductType.SUBSCRIPTION);
      await this.recordTerminalOrder(claimed.orderId);
      this.logger.error({
        msg: 'Subscription item failed',
        context: SubscriptionWorkerService.name,
        workerId: this.workerId,
        messageId: envelope.messageId,
        orderId: claimed.orderId,
        orderItemId: claimed.id,
        attempts: claimed.attempts,
        durationMs: Date.now() - started,
        itemStatus: 'FAILED',
        errorCode: error instanceof PermanentSubscriptionFulfillmentError ? error.errorCode : 'FULFILLMENT_FAILED',
      });
      return { action: 'ack' };
    } catch (persistError) {
      return { action: 'retry', reason: sanitizeFulfillmentReason(describeError(persistError)) };
    }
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
