import { randomUUID } from 'node:crypto';
import { Injectable, Logger, Optional } from '@nestjs/common';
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
import { isPrismaUniqueViolation } from '../../common/prisma-errors.js';
import { calculateRetryDelayMs } from '../../infrastructure/outbox/outbox.retry.js';
import { OutboxService } from '../../infrastructure/outbox/services/outbox.service.js';
import {
  OUTBOX_AGGREGATE_ORDER_ITEM,
  OUTBOX_EVENT_DIGITAL_FULFILLMENT_REQUESTED,
  OUTBOX_EVENT_PHYSICAL_FULFILLMENT_REQUESTED,
  OUTBOX_EVENT_SUBSCRIPTION_FULFILLMENT_REQUESTED,
} from '../../infrastructure/outbox/outbox.constants.js';
import { OrderEventsService } from '../order-events/order-events.service.js';
import { MetricsService } from '../../infrastructure/observe/metrics/metrics.service.js';
import { OrderFinalizationService } from '../orders/order-finalization.service.js';
import { InventoriesService } from '../inventories/inventories.service.js';
import { FULFILLMENT_FAILURE_REASON_MAX_LENGTH } from './fulfillment.constants.js';

export type FulfillmentItemRow = {
  id: string;
  orderId: string;
  productId: string;
  productType: ProductType;
  quantity: number;
  status: OrderItemStatus;
  attempts: number;
  maxAttempts: number;
  processingToken: string | null;
  processingExpiresAt: Date | null;
  nextRetryAt: Date | null;
  failureReason: string | null;
  completedAt: Date | null;
};

export type FulfillmentOrderRow = {
  id: string;
  customerId: string;
  status: OrderStatus;
};

export type FulfillmentPaymentRow = {
  id: string;
  status: PaymentStatus;
};

export type FulfillmentContext = {
  order: FulfillmentOrderRow;
  payment: FulfillmentPaymentRow;
  item: FulfillmentItemRow;
  leaseValid: boolean;
};

export type ClaimedFulfillmentItem = FulfillmentItemRow & {
  processingToken: string;
  processingExpiresAt: Date;
};

export type ClaimItemResult =
  | { kind: 'claimed'; claimed: ClaimedFulfillmentItem; context: FulfillmentContext; previousOrderStatus: OrderStatus }
  | { kind: 'already-processed' }
  | { kind: 'already-completed'; context: FulfillmentContext }
  | { kind: 'processing'; context: FulfillmentContext }
  | { kind: 'retry-pending'; context: FulfillmentContext }
  | { kind: 'failed'; context: FulfillmentContext }
  | { kind: 'cancelled'; context: FulfillmentContext }
  | { kind: 'attempts-exhausted'; context: FulfillmentContext }
  | { kind: 'stale-generation'; context: FulfillmentContext }
  | { kind: 'payment-not-successful'; context: FulfillmentContext }
  | { kind: 'ineligible'; context: FulfillmentContext; reason: string }
  | { kind: 'invalid-relationship'; reason: string }
  | { kind: 'missing' };

export type OwnershipResult = 'finalized' | 'ownership-lost';

export class OwnershipLostError extends Error {
  constructor() {
    super('Fulfillment ownership was lost');
    this.name = 'OwnershipLostError';
  }
}

type LockedOrder = { id: string; customer_id: string; status: OrderStatus };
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
  processing_token: string | null;
  processing_expires_at: Date | null;
  next_retry_at: Date | null;
  failure_reason: string | null;
  completed_at: Date | null;
  lease_valid?: boolean;
};

const ELIGIBLE_ORDER_STATUSES = new Set<OrderStatus>([OrderStatus.PAID, OrderStatus.PROCESSING]);

@Injectable()
export class FulfillmentService {
  private readonly logger = new Logger(FulfillmentService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly orderEvents: OrderEventsService,
    private readonly orderFinalization: OrderFinalizationService,
    private readonly outbox: OutboxService,
    @Optional() private readonly config?: ConfigService,
    @Optional() private readonly inventories?: InventoriesService,
    @Optional() private readonly metrics?: MetricsService,
  ) {}

  async hasProcessedMessage(consumerName: string, messageId: string): Promise<boolean> {
    const existing = await this.prisma.processedMessage.findUnique({
      where: { consumerName_messageId: { consumerName, messageId } },
    });
    return existing !== null;
  }

  async recordProcessedMessage(consumerName: string, messageId: string): Promise<void> {
    try {
      await this.prisma.processedMessage.create({ data: { consumerName, messageId } });
    } catch (error) {
      if (!isPrismaUniqueViolation(error)) throw error;
    }
  }

  async loadContext(orderId: string, orderItemId: string): Promise<FulfillmentContext | 'missing' | 'mismatch'> {
    const item = await this.prisma.orderItem.findUnique({ where: { id: orderItemId } });
    if (!item) return 'missing';
    if (item.orderId !== orderId) return 'mismatch';
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      select: { id: true, customerId: true, status: true },
    });
    if (!order) return 'missing';
    const payment = await this.prisma.payment.findUnique({
      where: { orderId },
      select: { id: true, status: true },
    });
    if (!payment) return 'missing';
    const leaseRows = await this.prisma.$queryRaw<Array<{ lease_valid: boolean }>>`
      SELECT (processing_expires_at IS NOT NULL AND processing_expires_at > NOW()) AS lease_valid
      FROM order_items
      WHERE id = ${orderItemId}::uuid
    `;
    return {
      order,
      payment,
      item: this.fromPrismaItem(item),
      leaseValid: leaseRows[0]?.lease_valid ?? false,
    };
  }

  /**
   * Atomically claims a PENDING item. Locks Order → Payment → Order Item.
   * Uses the persisted maxAttempts; configuration is not written onto existing rows.
   */
  async claimItem(input: {
    orderId: string;
    orderItemId: string;
    expectedProductType: ProductType;
    consumerName: string;
    messageId?: string;
    leaseDurationMs: number;
    correlationId: string;
    expectedAttempts: number;
  }): Promise<ClaimItemResult> {
    const result = await this.prisma.$transaction(async (tx): Promise<ClaimItemResult> => {
      if (input.messageId && (await this.hasProcessedMessageTx(tx, input.consumerName, input.messageId))) {
        return { kind: 'already-processed' };
      }

      const locked = await this.lockOrderPaymentAndItem(tx, input.orderId, input.orderItemId);
      if (!locked) return { kind: 'missing' };
      if (locked.item.orderId !== input.orderId) {
        return { kind: 'invalid-relationship', reason: 'Order item does not belong to the order' };
      }
      if (locked.item.productType !== input.expectedProductType) {
        return { kind: 'invalid-relationship', reason: `Order item product type is ${locked.item.productType}` };
      }

      const classified = this.classifyLocked(locked);
      if (classified) return classified;
      if (locked.item.attempts !== input.expectedAttempts) {
        return { kind: 'stale-generation', context: locked };
      }

      const claimedRows = await tx.$queryRaw<LockedItem[]>`
        UPDATE order_items
        SET
          status = 'PROCESSING'::order_item_status,
          attempts = attempts + 1,
          processing_token = gen_random_uuid(),
          processing_expires_at = NOW() + (${input.leaseDurationMs} * INTERVAL '1 millisecond'),
          next_retry_at = NULL,
          updated_at = NOW()
        WHERE id = ${input.orderItemId}::uuid
          AND order_id = ${input.orderId}::uuid
          AND product_type = ${input.expectedProductType}::product_type
          AND status = 'PENDING'::order_item_status
          AND attempts = ${input.expectedAttempts}
          AND attempts < max_attempts
        RETURNING
          id, order_id, product_id, product_type, quantity, status, attempts, max_attempts,
          processing_token, processing_expires_at, next_retry_at, failure_reason, completed_at
      `;
      const claimed = claimedRows[0];
      if (!claimed?.processing_token || !claimed.processing_expires_at) {
        const current = await this.lockOrderPaymentAndItem(tx, input.orderId, input.orderItemId);
        if (!current) return { kind: 'missing' };
        if (current.item.status === OrderItemStatus.PENDING && current.item.attempts !== input.expectedAttempts) {
          return { kind: 'stale-generation', context: current };
        }
        return this.classifyLocked(current) ?? { kind: 'attempts-exhausted', context: current };
      }

      if (locked.order.status === OrderStatus.PAID) {
        await tx.order.update({
          where: { id: input.orderId },
          data: { status: OrderStatus.PROCESSING },
        });
      }

      await this.orderEvents.append(
        {
          orderId: input.orderId,
          orderItemId: input.orderItemId,
          eventType: OrderEventType.ITEM_PROCESSING_STARTED,
          previousStatus: OrderItemStatus.PENDING,
          newStatus: OrderItemStatus.PROCESSING,
          metadata: {
            productType: claimed.product_type,
            attempt: claimed.attempts,
            correlationId: input.correlationId,
          },
        },
        tx,
      );

      return {
        kind: 'claimed',
        claimed: this.toClaimed(claimed),
        previousOrderStatus: locked.order.status,
        context: {
          ...locked,
          item: this.fromLockedItem(claimed),
          order: {
            ...locked.order,
            status: locked.order.status === OrderStatus.PAID ? OrderStatus.PROCESSING : locked.order.status,
          },
        },
      };
    });
    if (result.kind === 'claimed') {
      this.metrics?.recordFulfillmentAttempt(input.expectedProductType);
      if (result.previousOrderStatus === OrderStatus.PAID) {
        this.metrics?.recordOrderTransition('PAID', 'PROCESSING');
      }
    }
    return result;
  }

  async completeOwnedItem(
    tx: Prisma.TransactionClient,
    input: {
      orderId: string;
      orderItemId: string;
      processingToken: string;
      consumerName: string;
      messageId?: string;
      correlationId: string;
      metadata?: Prisma.InputJsonValue;
    },
  ): Promise<OwnershipResult> {
    const locked = await this.lockOrderPaymentAndItem(tx, input.orderId, input.orderItemId);
    if (!locked) return 'ownership-lost';
    if (locked.payment.status !== PaymentStatus.SUCCEEDED) return 'ownership-lost';

    const updated = await tx.$executeRaw`
      UPDATE order_items
      SET
        status = 'COMPLETED'::order_item_status,
        completed_at = NOW(),
        processing_token = NULL,
        processing_expires_at = NULL,
        next_retry_at = NULL,
        failure_reason = NULL,
        updated_at = NOW()
      WHERE id = ${input.orderItemId}::uuid
        AND status = 'PROCESSING'::order_item_status
        AND processing_token = ${input.processingToken}::uuid
        AND processing_expires_at > NOW()
    `;
    if (updated !== 1) return 'ownership-lost';

    await this.orderEvents.append(
      {
        orderId: input.orderId,
        orderItemId: input.orderItemId,
        eventType: OrderEventType.ITEM_COMPLETED,
        previousStatus: OrderItemStatus.PROCESSING,
        newStatus: OrderItemStatus.COMPLETED,
        metadata: {
          productType: locked.item.productType,
          attempt: locked.item.attempts,
          correlationId: input.correlationId,
          details: input.metadata ?? null,
        },
      },
      tx,
    );
    await this.orderFinalization.finalizeLockedOrder(tx, input.orderId, input.correlationId);
    if (input.messageId) await this.insertProcessedMessage(tx, input.consumerName, input.messageId);
    return 'finalized';
  }

  async scheduleOwnedRetry(
    tx: Prisma.TransactionClient,
    input: {
      orderId: string;
      orderItemId: string;
      processingToken: string;
      reason: string;
      retryDelayMs: number;
      consumerName: string;
      messageId?: string;
      correlationId: string;
    },
  ): Promise<OwnershipResult> {
    const reason = sanitizeFulfillmentReason(input.reason);
    const locked = await this.lockOrderPaymentAndItem(tx, input.orderId, input.orderItemId);
    if (!locked) return 'ownership-lost';

    const updated = await tx.$executeRaw`
      UPDATE order_items
      SET
        status = 'RETRY_PENDING'::order_item_status,
        failure_reason = ${reason},
        next_retry_at = NOW() + (${input.retryDelayMs} * INTERVAL '1 millisecond'),
        processing_token = NULL,
        processing_expires_at = NULL,
        updated_at = NOW()
      WHERE id = ${input.orderItemId}::uuid
        AND status = 'PROCESSING'::order_item_status
        AND processing_token = ${input.processingToken}::uuid
        AND processing_expires_at > NOW()
        AND attempts < max_attempts
    `;
    if (updated !== 1) return 'ownership-lost';

    await this.orderEvents.append(
      {
        orderId: input.orderId,
        orderItemId: input.orderItemId,
        eventType: OrderEventType.RETRY_SCHEDULED,
        previousStatus: OrderItemStatus.PROCESSING,
        newStatus: OrderItemStatus.RETRY_PENDING,
        metadata: {
          productType: locked.item.productType,
          attempt: locked.item.attempts,
          correlationId: input.correlationId,
          reason,
        },
      },
      tx,
    );
    await this.orderFinalization.finalizeLockedOrder(tx, input.orderId, input.correlationId);
    if (input.messageId) await this.insertProcessedMessage(tx, input.consumerName, input.messageId);
    return 'finalized';
  }

  async failOwnedItem(
    tx: Prisma.TransactionClient,
    input: {
      orderId: string;
      orderItemId: string;
      processingToken: string;
      reason: string;
      consumerName: string;
      messageId?: string;
      correlationId: string;
    },
  ): Promise<OwnershipResult> {
    const reason = sanitizeFulfillmentReason(input.reason);
    const locked = await this.lockOrderPaymentAndItem(tx, input.orderId, input.orderItemId);
    if (!locked) return 'ownership-lost';

    const updated = await tx.$executeRaw`
      UPDATE order_items
      SET
        status = 'FAILED'::order_item_status,
        failure_reason = ${reason},
        processing_token = NULL,
        processing_expires_at = NULL,
        next_retry_at = NULL,
        updated_at = NOW()
      WHERE id = ${input.orderItemId}::uuid
        AND status = 'PROCESSING'::order_item_status
        AND processing_token = ${input.processingToken}::uuid
        AND processing_expires_at > NOW()
    `;
    if (updated !== 1) return 'ownership-lost';

    await this.orderEvents.append(
      {
        orderId: input.orderId,
        orderItemId: input.orderItemId,
        eventType: OrderEventType.ITEM_FAILED,
        previousStatus: OrderItemStatus.PROCESSING,
        newStatus: OrderItemStatus.FAILED,
        metadata: {
          productType: locked.item.productType,
          attempt: locked.item.attempts,
          correlationId: input.correlationId,
          reason,
        },
      },
      tx,
    );
    await this.orderFinalization.finalizeLockedOrder(tx, input.orderId, input.correlationId);
    if (input.messageId) await this.insertProcessedMessage(tx, input.consumerName, input.messageId);
    return 'finalized';
  }

  retryDelayMs(attempts: number, baseDelayMs: number, maxDelayMs: number, random?: () => number): number {
    return calculateRetryDelayMs(attempts, baseDelayMs, maxDelayMs, random);
  }

  async listRecoverableFulfillmentItems(
    limit: number,
  ): Promise<Array<{ orderId: string; orderItemId: string; productType: ProductType; kind: 'expired' | 'retry' | 'pending' }>> {
    if (limit <= 0) return [];
    const expiredAndRetry = await this.prisma.$queryRaw<
      Array<{ orderId: string; orderItemId: string; productType: ProductType; kind: 'expired' | 'retry' }>
    >`
      SELECT order_id AS "orderId", id AS "orderItemId", product_type AS "productType",
        CASE
          WHEN status = 'PROCESSING'::order_item_status THEN 'expired'
          ELSE 'retry'
        END AS kind
      FROM order_items
      WHERE product_type IN (${Prisma.join(this.recoverableProductTypes().map((type) => Prisma.sql`${type}::product_type`))})
        AND (
          (status = 'PROCESSING'::order_item_status AND processing_expires_at <= NOW())
          OR (status = 'RETRY_PENDING'::order_item_status AND next_retry_at IS NOT NULL AND next_retry_at <= NOW())
        )
      ORDER BY COALESCE(processing_expires_at, next_retry_at) ASC, id ASC
      LIMIT ${limit}
    `;
    const remaining = limit - expiredAndRetry.length;
    if (remaining <= 0) return expiredAndRetry;
    const stalePending = await this.listStalePendingFulfillmentItems(remaining);
    return [...expiredAndRetry, ...stalePending];
  }

  async listStalePendingFulfillmentItems(
    limit: number,
  ): Promise<Array<{ orderId: string; orderItemId: string; productType: ProductType; kind: 'pending' }>> {
    if (limit <= 0) return [];
    const graceMs = this.pendingRecoveryGraceMs();
    return this.prisma.$queryRaw<
      Array<{ orderId: string; orderItemId: string; productType: ProductType; kind: 'pending' }>
    >`
      SELECT item.order_id AS "orderId", item.id AS "orderItemId", item.product_type AS "productType", 'pending' AS kind
      FROM order_items AS item
      INNER JOIN payments AS payment ON payment.order_id = item.order_id
      INNER JOIN orders AS parent ON parent.id = item.order_id
      WHERE item.product_type IN (${Prisma.join(this.recoverableProductTypes().map((type) => Prisma.sql`${type}::product_type`))})
        AND item.status = 'PENDING'::order_item_status
        AND payment.status = 'SUCCEEDED'::payment_status
        AND parent.status IN ('PAID'::order_status, 'PROCESSING'::order_status)
        AND item.updated_at <= NOW() - (${graceMs} * INTERVAL '1 millisecond')
      ORDER BY item.updated_at ASC, item.id ASC
      LIMIT ${limit}
    `;
  }

  async recoverExpiredFulfillmentItem(
    orderId: string,
    orderItemId: string,
    correlationId: string,
  ): Promise<'recovered' | 'skipped' | 'inconsistent'> {
    return this.prisma.$transaction(async (tx) => {
      const locked = await this.lockOrderPaymentAndItem(tx, orderId, orderItemId);
      if (!locked) return 'skipped';
      if (!this.isRecoverableProductType(locked.item.productType)) {
        return 'skipped';
      }
      if (locked.item.status !== OrderItemStatus.PROCESSING) return 'skipped';
      if (locked.leaseValid) return 'skipped';

      if (locked.item.productType === ProductType.DIGITAL) {
        const entitlement = await tx.digitalEntitlement.findUnique({
          where: { orderItemId },
          select: { id: true, customerId: true, productId: true, orderItemId: true },
        });
        if (entitlement) {
          const matches =
            entitlement.orderItemId === orderItemId &&
            entitlement.customerId === locked.order.customerId &&
            entitlement.productId === locked.item.productId;
          if (matches) {
            const completed = await tx.$executeRaw`
              UPDATE order_items
              SET
                status = 'COMPLETED'::order_item_status,
                completed_at = NOW(),
                processing_token = NULL,
                processing_expires_at = NULL,
                next_retry_at = NULL,
                failure_reason = NULL,
                updated_at = NOW()
              WHERE id = ${orderItemId}::uuid
                AND status = 'PROCESSING'::order_item_status
                AND processing_expires_at <= NOW()
            `;
            if (completed !== 1) return 'skipped';
            await this.orderEvents.append(
              {
                orderId,
                orderItemId,
                eventType: OrderEventType.ITEM_COMPLETED,
                previousStatus: OrderItemStatus.PROCESSING,
                newStatus: OrderItemStatus.COMPLETED,
                metadata: {
                  productType: locked.item.productType,
                  attempt: locked.item.attempts,
                  correlationId,
                  entitlementId: entitlement.id,
                  reconciled: true,
                },
              },
              tx,
            );
            await this.orderFinalization.finalizeLockedOrder(tx, orderId, correlationId);
            return 'recovered';
          }

          this.logger.error({
            msg: 'Expired digital item has an inconsistent entitlement',
            context: FulfillmentService.name,
            orderId,
            orderItemId,
            entitlementId: entitlement.id,
            errorCode: 'INCONSISTENT_ENTITLEMENT',
          });
          const failed = await tx.$executeRaw`
            UPDATE order_items
            SET
              status = 'FAILED'::order_item_status,
              failure_reason = 'INCONSISTENT_ENTITLEMENT',
              processing_token = NULL,
              processing_expires_at = NULL,
              next_retry_at = NULL,
              updated_at = NOW()
            WHERE id = ${orderItemId}::uuid
              AND status = 'PROCESSING'::order_item_status
              AND processing_expires_at <= NOW()
          `;
          if (failed !== 1) return 'skipped';
          await this.orderEvents.append(
            {
              orderId,
              orderItemId,
              eventType: OrderEventType.ITEM_FAILED,
              previousStatus: OrderItemStatus.PROCESSING,
              newStatus: OrderItemStatus.FAILED,
              metadata: {
                productType: locked.item.productType,
                attempt: locked.item.attempts,
                correlationId,
                reason: 'INCONSISTENT_ENTITLEMENT',
              },
            },
            tx,
          );
          await this.orderFinalization.finalizeLockedOrder(tx, orderId, correlationId);
          return 'recovered';
        }
      }

      if (locked.item.productType === ProductType.SUBSCRIPTION) {
        const activation = await tx.subscriptionActivation.findUnique({
          where: { orderItemId },
          select: { id: true },
        });
        if (activation) {
          this.logger.error({
            msg: 'Expired subscription item has an unexpected activation',
            context: FulfillmentService.name,
            orderId,
            orderItemId,
            subscriptionActivationId: activation.id,
            errorCode: 'INCONSISTENT_ACTIVATION',
          });
          return 'inconsistent';
        }
      }

      if (locked.item.productType === ProductType.PHYSICAL) {
        if (this.inventories) {
          await this.inventories.lockByProductId(tx, locked.item.productId);
        }
        const reservation = this.inventories
          ? await this.inventories.lockReservation(tx, orderItemId)
          : await tx.inventoryReservation.findUnique({
              where: { orderItemId },
              select: { id: true, status: true },
            });
        const shipments = await tx.$queryRaw<Array<{ id: string; status: string }>>`
          SELECT id, status
          FROM shipments
          WHERE order_item_id = ${orderItemId}::uuid
          FOR UPDATE
        `;
        const shipment = shipments[0];
        if (reservation?.status === 'CONFIRMED' || shipment) {
          this.logger.error({
            msg: 'Expired physical item has unexpected fulfillment effects',
            context: FulfillmentService.name,
            orderId,
            orderItemId,
            reservationId: reservation?.id,
            shipmentId: shipment?.id,
            errorCode: 'INCONSISTENT_PHYSICAL_FULFILLMENT',
          });
          return 'inconsistent';
        }
        if (reservation?.status === 'RESERVED') {
          this.logger.warn({
            msg: 'Releasing historical reserved inventory after an expired physical lease',
            context: FulfillmentService.name,
            orderId,
            orderItemId,
            reservationId: reservation.id,
            errorCode: 'HISTORICAL_RESERVED',
          });
          if (!this.inventories) {
            return 'inconsistent';
          }
          await this.inventories.lockByProductId(tx, locked.item.productId);
          await this.inventories.releaseReservation(tx, { orderId, orderItemId, correlationId });
        }
      }

      if (locked.item.attempts >= locked.item.maxAttempts) {
        await tx.orderItem.update({
          where: { id: orderItemId },
          data: {
            status: OrderItemStatus.FAILED,
            failureReason: 'processing lease expired after maximum attempts',
            processingToken: null,
            processingExpiresAt: null,
            nextRetryAt: null,
          },
        });
        await this.orderEvents.append(
          {
            orderId,
            orderItemId,
            eventType: OrderEventType.ITEM_FAILED,
            previousStatus: OrderItemStatus.PROCESSING,
            newStatus: OrderItemStatus.FAILED,
            metadata: { productType: locked.item.productType, attempt: locked.item.attempts, correlationId },
          },
          tx,
        );
      } else {
        await tx.$executeRaw`
          UPDATE order_items
          SET
            status = 'RETRY_PENDING'::order_item_status,
            failure_reason = 'processing lease expired; retry scheduled',
            processing_token = NULL,
            processing_expires_at = NULL,
            next_retry_at = NOW(),
            updated_at = NOW()
          WHERE id = ${orderItemId}::uuid
            AND status = 'PROCESSING'::order_item_status
        `;
        await this.orderEvents.append(
          {
            orderId,
            orderItemId,
            eventType: OrderEventType.RETRY_SCHEDULED,
            previousStatus: OrderItemStatus.PROCESSING,
            newStatus: OrderItemStatus.RETRY_PENDING,
            metadata: { productType: locked.item.productType, attempt: locked.item.attempts, correlationId },
          },
          tx,
        );
      }

      await this.orderFinalization.finalizeLockedOrder(tx, orderId, correlationId);
      return 'recovered';
    });
  }

  async dispatchDueFulfillmentRetry(
    orderId: string,
    orderItemId: string,
    correlationId: string,
  ): Promise<'dispatched' | 'skipped'> {
    return this.prisma.$transaction(async (tx) => {
      const locked = await this.lockOrderPaymentAndItem(tx, orderId, orderItemId);
      if (!locked) return 'skipped';
      if (!this.isRecoverableProductType(locked.item.productType)) {
        return 'skipped';
      }
      if (locked.item.status !== OrderItemStatus.RETRY_PENDING) return 'skipped';
      if (!locked.item.nextRetryAt) return 'skipped';

      const due = await tx.$queryRaw<Array<{ due: boolean }>>`
        SELECT (next_retry_at <= NOW()) AS due
        FROM order_items
        WHERE id = ${orderItemId}::uuid
      `;
      if (!due[0]?.due) return 'skipped';
      if (locked.item.attempts >= locked.item.maxAttempts) {
        if (locked.item.productType === ProductType.PHYSICAL && this.inventories) {
          await this.inventories.lockByProductId(tx, locked.item.productId);
          const reservation = await this.inventories.lockReservation(tx, orderItemId);
          if (reservation?.status === 'RESERVED') {
            await this.inventories.releaseReservation(tx, { orderId, orderItemId, correlationId });
          }
        }
        await tx.orderItem.update({
          where: { id: orderItemId },
          data: {
            status: OrderItemStatus.FAILED,
            failureReason: locked.item.failureReason ?? 'fulfillment attempts exhausted',
            nextRetryAt: null,
            processingToken: null,
            processingExpiresAt: null,
          },
        });
        await this.orderEvents.append(
          {
            orderId,
            orderItemId,
            eventType: OrderEventType.ITEM_FAILED,
            previousStatus: OrderItemStatus.RETRY_PENDING,
            newStatus: OrderItemStatus.FAILED,
            metadata: { productType: locked.item.productType, attempt: locked.item.attempts, correlationId },
          },
          tx,
        );
        await this.orderFinalization.finalizeLockedOrder(tx, orderId, correlationId);
        return 'dispatched';
      }
      if (locked.payment.status !== PaymentStatus.SUCCEEDED) return 'skipped';
      if (!ELIGIBLE_ORDER_STATUSES.has(locked.order.status) && locked.order.status !== OrderStatus.PAID) {
        return 'skipped';
      }

      const updated = await tx.$executeRaw`
        UPDATE order_items
        SET
          status = 'PENDING'::order_item_status,
          next_retry_at = NULL,
          updated_at = NOW()
        WHERE id = ${orderItemId}::uuid
          AND status = 'RETRY_PENDING'::order_item_status
          AND next_retry_at <= NOW()
          AND attempts < max_attempts
      `;
      if (updated !== 1) return 'skipped';

      await this.outbox.insert(
        {
          eventId: randomUUID(),
          eventType: fulfillmentEventTypeFor(locked.item.productType),
          aggregateType: OUTBOX_AGGREGATE_ORDER_ITEM,
          aggregateId: orderItemId,
          payload: { orderId, orderItemId, expectedAttempts: locked.item.attempts },
        },
        tx,
      );
      return 'dispatched';
    });
  }

  async recoverStalePendingFulfillmentItem(
    orderId: string,
    orderItemId: string,
    correlationId: string,
  ): Promise<'recovered' | 'skipped' | 'failed'> {
    const graceMs = this.pendingRecoveryGraceMs();
    const maxOutboxEvents = this.pendingRecoveryMaxOutboxEvents();
    return this.prisma.$transaction(async (tx) => {
      const locked = await this.lockOrderPaymentAndItem(tx, orderId, orderItemId);
      if (!locked) return 'skipped';
      if (!this.isRecoverableProductType(locked.item.productType)) return 'skipped';
      if (locked.item.status !== OrderItemStatus.PENDING) return 'skipped';
      if (locked.payment.status !== PaymentStatus.SUCCEEDED) return 'skipped';
      if (!ELIGIBLE_ORDER_STATUSES.has(locked.order.status)) return 'skipped';

      const due = await tx.$queryRaw<Array<{ due: boolean }>>`
        SELECT (updated_at <= NOW() - (${graceMs} * INTERVAL '1 millisecond')) AS due
        FROM order_items
        WHERE id = ${orderItemId}::uuid
      `;
      if (!due[0]?.due) return 'skipped';

      const eventType = fulfillmentEventTypeFor(locked.item.productType);
      const unpublished = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT id
        FROM outbox_events
        WHERE aggregate_id = ${orderItemId}::uuid
          AND event_type = ${eventType}
          AND status IN ('PENDING'::outbox_status, 'PROCESSING'::outbox_status)
        LIMIT 1
      `;
      if (unpublished[0]) return 'skipped';

      const counted = await tx.$queryRaw<Array<{ count: number }>>`
        SELECT COUNT(*)::int AS count
        FROM outbox_events
        WHERE aggregate_id = ${orderItemId}::uuid
          AND event_type = ${eventType}
          AND created_at >= COALESCE(
            (
              SELECT MAX(created_at)
              FROM order_events
              WHERE order_item_id = ${orderItemId}::uuid
                AND event_type = 'RETRY_SCHEDULED'::order_event_type
                AND metadata->>'trigger' = 'MANUAL'
            ),
            '-infinity'::timestamptz
          )
      `;
      if ((counted[0]?.count ?? 0) >= maxOutboxEvents) {
        const failed = await tx.$executeRaw`
          UPDATE order_items
          SET
            status = 'FAILED'::order_item_status,
            failure_reason = 'pending fulfillment recovery exhausted',
            next_retry_at = NULL,
            processing_token = NULL,
            processing_expires_at = NULL,
            updated_at = NOW()
          WHERE id = ${orderItemId}::uuid
            AND status = 'PENDING'::order_item_status
        `;
        if (failed !== 1) return 'skipped';
        await this.orderEvents.append(
          {
            orderId,
            orderItemId,
            eventType: OrderEventType.ITEM_FAILED,
            previousStatus: OrderItemStatus.PENDING,
            newStatus: OrderItemStatus.FAILED,
            metadata: {
              productType: locked.item.productType,
              attempt: locked.item.attempts,
              correlationId,
              reason: 'pending fulfillment recovery exhausted',
            },
          },
          tx,
        );
        await this.orderFinalization.finalizeLockedOrder(tx, orderId, correlationId);
        return 'failed';
      }

      await this.outbox.insert(
        {
          eventId: randomUUID(),
          eventType,
          aggregateType: OUTBOX_AGGREGATE_ORDER_ITEM,
          aggregateId: orderItemId,
          payload: { orderId, orderItemId, expectedAttempts: locked.item.attempts },
        },
        tx,
      );
      await tx.$executeRaw`
        UPDATE order_items
        SET updated_at = NOW()
        WHERE id = ${orderItemId}::uuid
          AND status = 'PENDING'::order_item_status
      `;
      return 'recovered';
    });
  }

  async listRecoverableDigitalItems(limit: number) {
    return this.listRecoverableFulfillmentItems(limit);
  }

  async recoverExpiredDigitalItem(orderId: string, orderItemId: string, correlationId: string) {
    return this.recoverExpiredFulfillmentItem(orderId, orderItemId, correlationId);
  }

  async dispatchDueDigitalRetry(orderId: string, orderItemId: string, correlationId: string) {
    return this.dispatchDueFulfillmentRetry(orderId, orderItemId, correlationId);
  }

  async lockOrderPaymentAndItem(
    tx: Prisma.TransactionClient,
    orderId: string,
    orderItemId: string,
  ): Promise<FulfillmentContext | null> {
    const orders = await tx.$queryRaw<LockedOrder[]>`
      SELECT id, customer_id, status
      FROM orders
      WHERE id = ${orderId}::uuid
      FOR UPDATE
    `;
    const payments = await tx.$queryRaw<LockedPayment[]>`
      SELECT id, status
      FROM payments
      WHERE order_id = ${orderId}::uuid
      FOR UPDATE
    `;
    const items = await tx.$queryRaw<LockedItem[]>`
      SELECT
        id, order_id, product_id, product_type, quantity, status, attempts, max_attempts,
        processing_token, processing_expires_at, next_retry_at, failure_reason, completed_at,
        (processing_expires_at IS NOT NULL AND processing_expires_at > NOW()) AS lease_valid
      FROM order_items
      WHERE id = ${orderItemId}::uuid
      FOR UPDATE
    `;
    const order = orders[0];
    const payment = payments[0];
    const item = items[0];
    if (!order || !payment || !item) return null;
    return {
      order: { id: order.id, customerId: order.customer_id, status: order.status },
      payment: { id: payment.id, status: payment.status },
      item: this.fromLockedItem(item),
      leaseValid: Boolean(item.lease_valid),
    };
  }

  private recoverableProductTypes(): ProductType[] {
    const types: ProductType[] = [ProductType.DIGITAL, ProductType.SUBSCRIPTION];
    if (this.isPhysicalRecoveryEnabled()) types.push(ProductType.PHYSICAL);
    return types;
  }

  private isPhysicalRecoveryEnabled(): boolean {
    return this.config?.get<boolean>('fulfillment.physicalRecoveryEnabled') === true;
  }

  private pendingRecoveryGraceMs(): number {
    return this.config?.get<number>('fulfillment.pendingRecoveryGraceMs') ?? 60_000;
  }

  private pendingRecoveryMaxOutboxEvents(): number {
    return this.config?.get<number>('fulfillment.pendingRecoveryMaxOutboxEvents') ?? 4;
  }

  private isRecoverableProductType(productType: ProductType): boolean {
    if (productType === ProductType.DIGITAL || productType === ProductType.SUBSCRIPTION) return true;
    return productType === ProductType.PHYSICAL && this.isPhysicalRecoveryEnabled();
  }

  private classifyLocked(context: FulfillmentContext): ClaimItemResult | null {
    if (context.payment.status !== PaymentStatus.SUCCEEDED) {
      return { kind: 'payment-not-successful', context };
    }
    if (context.order.status === OrderStatus.CANCELLED || context.order.status === OrderStatus.FAILED) {
      return { kind: 'ineligible', context, reason: `Order is ${context.order.status}` };
    }
    if (!ELIGIBLE_ORDER_STATUSES.has(context.order.status) && context.order.status !== OrderStatus.COMPLETED && context.order.status !== OrderStatus.PARTIALLY_FAILED) {
      if (context.item.status === OrderItemStatus.COMPLETED) return { kind: 'already-completed', context };
      return { kind: 'ineligible', context, reason: `Order is ${context.order.status}` };
    }
    if (context.item.status === OrderItemStatus.COMPLETED) return { kind: 'already-completed', context };
    if (context.item.status === OrderItemStatus.FAILED) return { kind: 'failed', context };
    if (context.item.status === OrderItemStatus.CANCELLED) return { kind: 'cancelled', context };
    if (context.item.status === OrderItemStatus.PROCESSING) return { kind: 'processing', context };
    if (context.item.status === OrderItemStatus.RETRY_PENDING) return { kind: 'retry-pending', context };
    if (context.item.status === OrderItemStatus.PENDING && context.item.attempts >= context.item.maxAttempts) {
      return { kind: 'attempts-exhausted', context };
    }
    if (context.item.status !== OrderItemStatus.PENDING) {
      return { kind: 'ineligible', context, reason: `Order item is ${String(context.item.status)}` };
    }
    if (!ELIGIBLE_ORDER_STATUSES.has(context.order.status)) {
      return { kind: 'ineligible', context, reason: `Order is ${context.order.status}` };
    }
    return null;
  }

  private async hasProcessedMessageTx(
    tx: Prisma.TransactionClient,
    consumerName: string,
    messageId: string,
  ): Promise<boolean> {
    const existing = await tx.processedMessage.findUnique({
      where: { consumerName_messageId: { consumerName, messageId } },
    });
    return existing !== null;
  }

  private async insertProcessedMessage(
    tx: Prisma.TransactionClient,
    consumerName: string,
    messageId: string,
  ): Promise<void> {
    await tx.processedMessage.create({ data: { consumerName, messageId } });
  }

  private fromPrismaItem(item: {
    id: string;
    orderId: string;
    productId: string;
    productType: ProductType;
    quantity: number;
    status: OrderItemStatus;
    attempts: number;
    maxAttempts: number;
    processingToken: string | null;
    processingExpiresAt: Date | null;
    nextRetryAt: Date | null;
    failureReason: string | null;
    completedAt: Date | null;
  }): FulfillmentItemRow {
    return { ...item };
  }

  private fromLockedItem(row: LockedItem): FulfillmentItemRow {
    return {
      id: row.id,
      orderId: row.order_id,
      productId: row.product_id,
      productType: row.product_type,
      quantity: row.quantity,
      status: row.status,
      attempts: row.attempts,
      maxAttempts: row.max_attempts,
      processingToken: row.processing_token,
      processingExpiresAt: row.processing_expires_at,
      nextRetryAt: row.next_retry_at,
      failureReason: row.failure_reason,
      completedAt: row.completed_at,
    };
  }

  private toClaimed(row: LockedItem): ClaimedFulfillmentItem {
    const item = this.fromLockedItem(row);
    if (!item.processingToken || !item.processingExpiresAt) {
      throw new Error('Claimed order item is missing ownership fields');
    }
    return { ...item, processingToken: item.processingToken, processingExpiresAt: item.processingExpiresAt };
  }
}

export function sanitizeFulfillmentReason(reason: string, maxLength = FULFILLMENT_FAILURE_REASON_MAX_LENGTH): string {
  return reason.replace(/\s+/g, ' ').trim().slice(0, maxLength) || 'fulfillment failed';
}

function fulfillmentEventTypeFor(productType: ProductType): string {
  if (productType === ProductType.SUBSCRIPTION) return OUTBOX_EVENT_SUBSCRIPTION_FULFILLMENT_REQUESTED;
  if (productType === ProductType.PHYSICAL) return OUTBOX_EVENT_PHYSICAL_FULFILLMENT_REQUESTED;
  return OUTBOX_EVENT_DIGITAL_FULFILLMENT_REQUESTED;
}
