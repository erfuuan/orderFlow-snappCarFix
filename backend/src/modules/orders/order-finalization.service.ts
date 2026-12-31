import { Injectable, Logger } from '@nestjs/common';
import {
  OrderEventType,
  OrderItemStatus,
  OrderStatus,
  PaymentStatus,
  Prisma,
} from '../../database/generated/client.js';
import { OrderEventsService } from '../order-events/order-events.service.js';
import { SPAN_ORDER_FINALIZE } from '../../infrastructure/observe/tracing/tracing.constants.js';
import { withSpan } from '../../infrastructure/observe/tracing/tracing.service.js';

const TERMINAL_ITEM_STATUSES = new Set<OrderItemStatus>([
  OrderItemStatus.COMPLETED,
  OrderItemStatus.FAILED,
  OrderItemStatus.CANCELLED,
]);

const NON_TERMINAL_ITEM_STATUSES = new Set<OrderItemStatus>([
  OrderItemStatus.PENDING,
  OrderItemStatus.PROCESSING,
  OrderItemStatus.RETRY_PENDING,
]);

const FULFILLMENT_STARTED_ORDER_STATUSES = new Set<OrderStatus>([
  OrderStatus.PROCESSING,
  OrderStatus.COMPLETED,
  OrderStatus.PARTIALLY_FAILED,
  OrderStatus.FAILED,
]);

type LockedOrder = {
  id: string;
  status: OrderStatus;
  failure_reason: string | null;
  completed_at: Date | null;
};

type StatusCountRow = {
  status: OrderItemStatus;
  count: bigint | number;
};

export type OrderFinalizationResult = {
  previousStatus: OrderStatus;
  status: OrderStatus;
  changed: boolean;
};

@Injectable()
export class OrderFinalizationService {
  private readonly logger = new Logger(OrderFinalizationService.name);

  constructor(private readonly orderEvents: OrderEventsService) {}

  /**
   * Recalculates a paid order from persisted item states.
   * The caller must already hold the parent order lock in the same transaction.
   */
  async finalizeLockedOrder(
    tx: Prisma.TransactionClient,
    orderId: string,
    correlationId: string,
  ): Promise<OrderFinalizationResult> {
    return withSpan(SPAN_ORDER_FINALIZE, async (span) => {
      const result = await this.finalizeLockedOrderInner(tx, orderId, correlationId);
      span.setAttributes({
        'order.id': orderId,
        'order.previous_status': result.previousStatus,
        'order.status': result.status,
        'order.finalization.changed': result.changed,
        'order.finalization.outcome': result.changed ? result.status : 'noop',
      });
      return result;
    });
  }

  private async finalizeLockedOrderInner(
    tx: Prisma.TransactionClient,
    orderId: string,
    correlationId: string,
  ): Promise<OrderFinalizationResult> {
    const orders = await tx.$queryRaw<LockedOrder[]>`
      SELECT id, status, failure_reason, completed_at
      FROM orders
      WHERE id = ${orderId}::uuid
      FOR UPDATE
    `;
    const order = orders[0];
    if (!order) {
      throw new Error(`Order ${orderId} was not found during finalization`);
    }

    const payments = await tx.$queryRaw<Array<{ status: PaymentStatus }>>`
      SELECT status
      FROM payments
      WHERE order_id = ${orderId}::uuid
      FOR UPDATE
    `;
    const payment = payments[0];
    if (!payment || payment.status !== PaymentStatus.SUCCEEDED) {
      return { previousStatus: order.status, status: order.status, changed: false };
    }

    const counts = await this.countItemStatuses(tx, orderId);
    const derived = this.derivePaidOrderStatus(order.status, counts);
    if (!derived) {
      return { previousStatus: order.status, status: order.status, changed: false };
    }
    if (derived === order.status) {
      return { previousStatus: order.status, status: order.status, changed: false };
    }
    if (order.status === OrderStatus.PROCESSING && derived === OrderStatus.PAID) {
      return { previousStatus: order.status, status: order.status, changed: false };
    }
    if (
      (order.status === OrderStatus.COMPLETED ||
        order.status === OrderStatus.PARTIALLY_FAILED ||
        order.status === OrderStatus.FAILED ||
        order.status === OrderStatus.CANCELLED) &&
      derived !== order.status
    ) {
      return { previousStatus: order.status, status: order.status, changed: false };
    }

    await tx.order.update({
      where: { id: orderId },
      data: {
        status: derived,
        completedAt: derived === OrderStatus.COMPLETED ? new Date() : order.completed_at,
        failureReason:
          derived === OrderStatus.FAILED || derived === OrderStatus.PARTIALLY_FAILED
            ? (order.failure_reason ?? 'one or more order items failed')
            : derived === OrderStatus.COMPLETED
              ? null
              : order.failure_reason,
      },
    });

    const eventType = this.terminalEventFor(derived);
    if (eventType) {
      await this.orderEvents.append(
        {
          orderId,
          eventType,
          previousStatus: order.status,
          newStatus: derived,
          metadata: { correlationId },
        },
        tx,
      );
    }

    this.logger.log({
      msg: derived === OrderStatus.COMPLETED ? 'Order completed' : 'Order status changed',
      context: OrderFinalizationService.name,
      orderId,
      correlationId,
      previousStatus: order.status,
      orderStatus: derived,
    });

    return { previousStatus: order.status, status: derived, changed: true };
  }

  derivePaidOrderStatus(
    currentStatus: OrderStatus,
    counts: Record<OrderItemStatus, number>,
  ): OrderStatus | null {
    const total = Object.values(counts).reduce((sum, count) => sum + count, 0);
    if (total === 0) return null;

    const pending = counts.PENDING;
    const processing = counts.PROCESSING;
    const retryPending = counts.RETRY_PENDING;
    const completed = counts.COMPLETED;
    const failed = counts.FAILED;
    const cancelled = counts.CANCELLED;
    const nonTerminal = pending + processing + retryPending;
    const terminal = completed + failed + cancelled;
    const started =
      FULFILLMENT_STARTED_ORDER_STATUSES.has(currentStatus) ||
      processing + retryPending + completed + failed > 0 ||
      (cancelled > 0 && currentStatus !== OrderStatus.PAID && currentStatus !== OrderStatus.PENDING);

    if (nonTerminal > 0) {
      if (!started && pending === total) return OrderStatus.PAID;
      return OrderStatus.PROCESSING;
    }
    if (terminal !== total) return OrderStatus.PROCESSING;
    if (completed === total) return OrderStatus.COMPLETED;
    if (completed > 0 && failed + cancelled > 0) return OrderStatus.PARTIALLY_FAILED;
    if (completed === 0 && failed > 0) return OrderStatus.FAILED;
    return OrderStatus.FAILED;
  }

  emptyCounts(): Record<OrderItemStatus, number> {
    return {
      PENDING: 0,
      PROCESSING: 0,
      RETRY_PENDING: 0,
      COMPLETED: 0,
      FAILED: 0,
      CANCELLED: 0,
    };
  }

  private async countItemStatuses(
    tx: Prisma.TransactionClient,
    orderId: string,
  ): Promise<Record<OrderItemStatus, number>> {
    const rows = await tx.$queryRaw<StatusCountRow[]>`
      SELECT status, COUNT(*)::int AS count
      FROM order_items
      WHERE order_id = ${orderId}::uuid
      GROUP BY status
    `;
    const counts = this.emptyCounts();
    for (const row of rows) {
      counts[row.status] = Number(row.count);
    }
    return counts;
  }

  private terminalEventFor(status: OrderStatus): OrderEventType | null {
    if (status === OrderStatus.COMPLETED) return OrderEventType.ORDER_COMPLETED;
    if (status === OrderStatus.PARTIALLY_FAILED) return OrderEventType.ORDER_PARTIALLY_FAILED;
    if (status === OrderStatus.FAILED) return OrderEventType.ORDER_FAILED;
    return null;
  }
}

export function isTerminalItemStatus(status: OrderItemStatus): boolean {
  return TERMINAL_ITEM_STATUSES.has(status);
}

export function isNonTerminalItemStatus(status: OrderItemStatus): boolean {
  return NON_TERMINAL_ITEM_STATUSES.has(status);
}
