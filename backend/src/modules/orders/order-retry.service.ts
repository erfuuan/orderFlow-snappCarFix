import { randomUUID } from 'node:crypto';
import { ConflictException, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  OrderEventType,
  OrderItemStatus,
  OrderStatus,
  PaymentStatus,
  Prisma,
  ProductType,
} from '../../database/generated/client.js';
import { PrismaService } from '../../database/prisma.service.js';
import { describeError } from '../../common/describe-error.js';
import {
  OUTBOX_AGGREGATE_ORDER_ITEM,
  OUTBOX_EVENT_DIGITAL_FULFILLMENT_REQUESTED,
  OUTBOX_EVENT_PHYSICAL_FULFILLMENT_REQUESTED,
  OUTBOX_EVENT_SUBSCRIPTION_FULFILLMENT_REQUESTED,
} from '../../infrastructure/outbox/outbox.constants.js';
import { OutboxService } from '../../infrastructure/outbox/services/outbox.service.js';
import { MetricsService } from '../../infrastructure/observe/metrics/metrics.service.js';
import { SPAN_ORDER_RETRY_MANUAL } from '../../infrastructure/observe/tracing/tracing.constants.js';
import { withSpan } from '../../infrastructure/observe/tracing/tracing.service.js';
import { OrderEventsService } from '../order-events/order-events.service.js';
import {
  isIntegrityFailureReason,
  MANUAL_RETRY_TRIGGER,
  nextManualRetryMaxAttempts,
  orderRetryTestHooks,
} from './order-retry.constants.js';
import type { RetryOrderResponseDto } from './dto/retry-order-response.dto.js';

const RETRYABLE_ORDER_STATUSES = new Set<OrderStatus>([
  OrderStatus.PROCESSING,
  OrderStatus.FAILED,
  OrderStatus.PARTIALLY_FAILED,
  OrderStatus.PAID,
]);

type LockedOrder = {
  id: string;
  customer_id: string;
  status: OrderStatus;
  failure_reason: string | null;
  completed_at: Date | null;
};

type LockedPayment = { id: string; status: PaymentStatus };

type LockedItem = {
  id: string;
  order_id: string;
  product_id: string;
  product_type: ProductType;
  quantity: number;
  status: OrderItemStatus;
  attempts: number;
  max_attempts: number;
  failure_reason: string | null;
};

type EligibleItem = LockedItem & { newMaxAttempts: number };

type Skip = { itemId: string; reason: string };

@Injectable()
export class OrderRetryService {
  private readonly logger = new Logger(OrderRetryService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly outbox: OutboxService,
    private readonly orderEvents: OrderEventsService,
    private readonly config: ConfigService,
    @Optional() private readonly metrics?: MetricsService,
  ) {}

  retryOrder(orderId: string, requestedByCustomerId: string): Promise<RetryOrderResponseDto> {
    return this.scheduleRetry({ orderId, requestedByCustomerId, itemId: null });
  }

  retryItem(orderId: string, itemId: string, requestedByCustomerId: string): Promise<RetryOrderResponseDto> {
    return this.scheduleRetry({ orderId, requestedByCustomerId, itemId });
  }

  private async scheduleRetry(input: {
    orderId: string;
    itemId: string | null;
    requestedByCustomerId: string;
  }): Promise<RetryOrderResponseDto> {
    return withSpan(SPAN_ORDER_RETRY_MANUAL, async (span) => {
      span.setAttribute('order.id', input.orderId);
      const result = await this.scheduleRetryInner(input);
      span.setAttribute('order.retry.scheduled_count', result.scheduledCount);
      return result;
    });
  }

  private async scheduleRetryInner(input: {
    orderId: string;
    itemId: string | null;
    requestedByCustomerId: string;
  }): Promise<RetryOrderResponseDto> {
    const started = Date.now();
    this.logger.log({
      msg: 'Manual retry requested',
      context: OrderRetryService.name,
      orderId: input.orderId,
      orderItemId: input.itemId,
      customerId: input.requestedByCustomerId,
    });

    try {
      const result = await this.prisma.$transaction((tx) => this.scheduleInTransaction(tx, input));
      if (result.scheduledCount > 0) {
        this.metrics?.recordRetryScheduled('manual', 'fulfillment');
      }
      this.logger.log({
        msg: 'Retry scheduled',
        context: OrderRetryService.name,
        orderId: result.orderId,
        customerId: input.requestedByCustomerId,
        scheduledCount: result.scheduledCount,
        durationMs: Date.now() - started,
      });
      return result;
    } catch (error) {
      if (error instanceof NotFoundException || error instanceof ConflictException) {
        throw error;
      }
      this.logger.error({
        msg: 'Transaction failure',
        context: OrderRetryService.name,
        orderId: input.orderId,
        orderItemId: input.itemId,
        customerId: input.requestedByCustomerId,
        durationMs: Date.now() - started,
        err: describeError(error),
      });
      throw error;
    }
  }

  private async scheduleInTransaction(
    tx: Prisma.TransactionClient,
    input: { orderId: string; itemId: string | null; requestedByCustomerId: string },
  ): Promise<RetryOrderResponseDto> {
    const orders = await tx.$queryRaw<LockedOrder[]>`
      SELECT id, customer_id, status, failure_reason, completed_at
      FROM orders
      WHERE id = ${input.orderId}::uuid
      FOR UPDATE
    `;
    const order = orders[0];
    if (!order) throw new NotFoundException('Order not found');

    if (order.status === OrderStatus.CANCELLED || order.status === OrderStatus.COMPLETED) {
      this.reject(input, 'ORDER_NOT_RETRYABLE', 'This order cannot be retried');
    }
    if (!RETRYABLE_ORDER_STATUSES.has(order.status)) {
      this.reject(input, 'ORDER_NOT_RETRYABLE', 'This order cannot be retried');
    }

    const payments = await tx.$queryRaw<LockedPayment[]>`
      SELECT id, status
      FROM payments
      WHERE order_id = ${input.orderId}::uuid
      FOR UPDATE
    `;
    const payment = payments[0];
    if (!payment || payment.status !== PaymentStatus.SUCCEEDED) {
      this.reject(input, 'PAYMENT_NOT_SUCCEEDED', 'This order cannot be retried');
    }

    if (input.itemId) {
      const existing = await tx.orderItem.findUnique({
        where: { id: input.itemId },
        select: { id: true, orderId: true },
      });
      if (!existing || existing.orderId !== input.orderId) {
        throw new NotFoundException('Item not found');
      }
    }

    const candidateIds = input.itemId
      ? [input.itemId]
      : (
          await tx.orderItem.findMany({
            where: { orderId: input.orderId, status: OrderItemStatus.FAILED },
            select: { id: true },
            orderBy: { id: 'asc' },
          })
        ).map((row) => row.id);

    if (candidateIds.length === 0) {
      this.reject(input, 'NO_ELIGIBLE_ITEMS', 'No eligible failed items exist');
    }

    const lockedItems = await tx.$queryRaw<LockedItem[]>`
      SELECT id, order_id, product_id, product_type, quantity, status, attempts, max_attempts, failure_reason
      FROM order_items
      WHERE order_id = ${input.orderId}::uuid
        AND id IN (${Prisma.join(candidateIds.map((id) => Prisma.sql`${id}::uuid`))})
      ORDER BY id ASC
      FOR UPDATE
    `;

    const additionalAttempts = this.config.getOrThrow<number>('manualRetry.additionalAttempts');
    const maxTotalAttempts = this.config.getOrThrow<number>('manualRetry.maxTotalAttempts');
    const eligible: EligibleItem[] = [];
    const skipped: Skip[] = [];

    const physicalProductIds = [
      ...new Set(lockedItems.filter((item) => item.product_type === ProductType.PHYSICAL).map((item) => item.product_id)),
    ].toSorted();
    for (const productId of physicalProductIds) {
      await tx.$queryRaw`
        SELECT id
        FROM inventories
        WHERE product_id = ${productId}::uuid
        FOR UPDATE
      `;
    }

    for (const item of lockedItems) {
      const skipReason = await this.skipReason(tx, item, additionalAttempts, maxTotalAttempts);
      if (skipReason) {
        skipped.push({ itemId: item.id, reason: skipReason });
        continue;
      }
      const newMaxAttempts = nextManualRetryMaxAttempts(
        item.attempts,
        item.max_attempts,
        additionalAttempts,
        maxTotalAttempts,
      );
      if (newMaxAttempts === null) {
        skipped.push({
          itemId: item.id,
          reason: item.attempts >= maxTotalAttempts ? 'LIFETIME_ATTEMPT_LIMIT' : 'NO_ATTEMPT_BUDGET',
        });
        continue;
      }
      eligible.push({ ...item, newMaxAttempts });
    }

    if (eligible.length === 0) {
      const concurrent = skipped.some((entry) => entry.reason === 'ITEM_NOT_FAILED');
      this.logger.warn({
        msg: concurrent ? 'Concurrent retry rejected' : 'Retry eligibility rejected',
        context: OrderRetryService.name,
        orderId: input.orderId,
        orderItemId: input.itemId,
        customerId: input.requestedByCustomerId,
        skipped,
      });
      throw new ConflictException(
        input.itemId ? 'This item cannot be retried' : 'No eligible failed items exist',
      );
    }

    for (const item of eligible) {
      const updated = await tx.$executeRaw`
        UPDATE order_items
        SET
          status = 'PENDING'::order_item_status,
          max_attempts = ${item.newMaxAttempts},
          processing_token = NULL,
          processing_expires_at = NULL,
          next_retry_at = NULL,
          completed_at = NULL,
          failure_reason = NULL,
          updated_at = NOW()
        WHERE id = ${item.id}::uuid
          AND order_id = ${input.orderId}::uuid
          AND status = 'FAILED'::order_item_status
          AND attempts = ${item.attempts}
      `;
      if (updated !== 1) {
        throw new ConflictException(input.itemId ? 'This item cannot be retried' : 'No eligible failed items exist');
      }
      this.logger.log({
        msg: 'Attempt budget updated',
        context: OrderRetryService.name,
        orderId: input.orderId,
        orderItemId: item.id,
        customerId: order.customer_id,
        productType: item.product_type,
        attempts: item.attempts,
        maxAttempts: item.newMaxAttempts,
      });
    }
    await orderRetryTestHooks.afterItemUpdate?.();

    await tx.order.update({
      where: { id: input.orderId },
      data: {
        status: OrderStatus.PROCESSING,
        failureReason: null,
        completedAt: null,
      },
    });
    await orderRetryTestHooks.afterOrderUpdate?.();

    for (const item of eligible) {
      await this.orderEvents.append(
        {
          orderId: input.orderId,
          orderItemId: item.id,
          eventType: OrderEventType.RETRY_SCHEDULED,
          previousStatus: OrderItemStatus.FAILED,
          newStatus: OrderItemStatus.PENDING,
          metadata: {
            trigger: MANUAL_RETRY_TRIGGER,
            previousStatus: OrderItemStatus.FAILED,
            previousFailureReason: item.failure_reason,
            attempts: item.attempts,
            previousMaxAttempts: item.max_attempts,
            newMaxAttempts: item.newMaxAttempts,
            requestedByCustomerId: input.requestedByCustomerId,
            productType: item.product_type,
          },
        },
        tx,
      );
    }
    await orderRetryTestHooks.afterRetryEvent?.();

    for (const item of eligible) {
      await this.outbox.insert(
        {
          eventId: randomUUID(),
          eventType: fulfillmentEventTypeFor(item.product_type),
          aggregateType: OUTBOX_AGGREGATE_ORDER_ITEM,
          aggregateId: item.id,
          payload: {
            orderId: input.orderId,
            orderItemId: item.id,
            expectedAttempts: item.attempts,
          },
        },
        tx,
      );
    }
    await orderRetryTestHooks.afterOutboxInsert?.();

    return {
      orderId: input.orderId,
      status: OrderStatus.PROCESSING,
      scheduledCount: eligible.length,
      scheduledItemIds: eligible.map((item) => item.id),
      skippedItems: skipped,
    };
  }

  private async skipReason(
    tx: Prisma.TransactionClient,
    item: LockedItem,
    additionalAttempts: number,
    maxTotalAttempts: number,
  ): Promise<string | null> {
    if (item.status !== OrderItemStatus.FAILED) return 'ITEM_NOT_FAILED';
    if (isIntegrityFailureReason(item.failure_reason)) return 'INELIGIBLE_FAILURE_REASON';
    if (item.attempts >= maxTotalAttempts) return 'LIFETIME_ATTEMPT_LIMIT';
    if (nextManualRetryMaxAttempts(item.attempts, item.max_attempts, additionalAttempts, maxTotalAttempts) === null) {
      return 'NO_ATTEMPT_BUDGET';
    }
    if (!(await this.effectsAreConsistent(tx, item))) return 'INCONSISTENT_FULFILLMENT_EFFECTS';
    return null;
  }

  private async effectsAreConsistent(tx: Prisma.TransactionClient, item: LockedItem): Promise<boolean> {
    if (item.product_type === ProductType.DIGITAL) {
      const entitlement = await tx.digitalEntitlement.findUnique({
        where: { orderItemId: item.id },
        select: { id: true },
      });
      return entitlement === null;
    }
    if (item.product_type === ProductType.SUBSCRIPTION) {
      const activation = await tx.subscriptionActivation.findUnique({
        where: { orderItemId: item.id },
        select: { id: true },
      });
      return activation === null;
    }

    const reservations = await tx.$queryRaw<Array<{ id: string; status: string; quantity: number }>>`
      SELECT id, status, quantity
      FROM inventory_reservations
      WHERE order_item_id = ${item.id}::uuid
      FOR UPDATE
    `;
    const shipments = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT id
      FROM shipments
      WHERE order_item_id = ${item.id}::uuid
      FOR UPDATE
    `;
    const reservation = reservations[0];
    if (shipments[0] || reservation?.status === 'CONFIRMED' || reservation?.status === 'RESERVED') {
      return false;
    }
    if (reservation && reservation.quantity !== item.quantity) return false;
    return true;
  }

  private reject(
    input: { orderId: string; itemId: string | null; requestedByCustomerId: string },
    reason: string,
    message: string,
  ): never {
    this.logger.warn({
      msg: 'Retry eligibility rejected',
      context: OrderRetryService.name,
      orderId: input.orderId,
      orderItemId: input.itemId,
      customerId: input.requestedByCustomerId,
      reason,
    });
    throw new ConflictException(message);
  }
}

function fulfillmentEventTypeFor(productType: ProductType): string {
  if (productType === ProductType.SUBSCRIPTION) return OUTBOX_EVENT_SUBSCRIPTION_FULFILLMENT_REQUESTED;
  if (productType === ProductType.PHYSICAL) return OUTBOX_EVENT_PHYSICAL_FULFILLMENT_REQUESTED;
  return OUTBOX_EVENT_DIGITAL_FULFILLMENT_REQUESTED;
}
