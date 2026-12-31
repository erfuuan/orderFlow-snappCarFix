import { randomUUID } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { describeError } from '../../common/describe-error.js';
import { OrderItemStatus, Prisma, ProductType } from '../../database/generated/client.js';
import { isPrismaUniqueViolation } from '../../common/prisma-errors.js';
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
        const claim = await this.fulfillment.claimItem({
          orderId: payload.orderId,
          orderItemId: payload.orderItemId,
          expectedProductType: ProductType.DIGITAL,
          consumerName: DIGITAL_FULFILLMENT_CONSUMER_NAME,
          messageId,
          leaseDurationMs: this.settings.processingLeaseMs,
          correlationId,
          expectedAttempts: envelope.payload.expectedAttempts ?? 0,
        });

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
        return this.executeClaimed(claim.claimed, envelope, started);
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
      const entitlement = await this.prisma.$transaction(async (tx) => {
        const created = await this.digital.createEntitlement(tx, {
          orderId: claimed.orderId,
          orderItemId: claimed.id,
        });
        const completed = await this.fulfillment.completeOwnedItem(tx, {
          orderId: claimed.orderId,
          orderItemId: claimed.id,
          processingToken: claimed.processingToken,
          consumerName: DIGITAL_FULFILLMENT_CONSUMER_NAME,
          messageId: envelope.messageId,
          correlationId: envelope.correlationId,
          metadata: { entitlementId: created.id, productType: ProductType.DIGITAL },
        });
        if (completed !== 'finalized') throw new OwnershipLostError();
        return created;
      });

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

  private isPermanentPersistenceError(error: unknown): boolean {
    return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2003';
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
