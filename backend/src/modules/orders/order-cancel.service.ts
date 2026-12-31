import { ConflictException, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import {
  OrderEventType,
  OrderItemStatus,
  OrderStatus,
  PaymentStatus,
  Prisma,
} from '../../database/generated/client.js';
import { PrismaService } from '../../database/prisma.service.js';
import { describeError } from '../../common/describe-error.js';
import { OrderEventsService } from '../order-events/order-events.service.js';
import { orderCancelTestHooks } from './order-cancel.constants.js';
import { MetricsService } from '../../infrastructure/observe/metrics/metrics.service.js';
import { OrdersService } from './orders.service.js';
import type { OrderDetailResponseDto } from './dto/order-response.dto.js';
import { SPAN_ORDER_CANCEL } from '../../infrastructure/observe/tracing/tracing.constants.js';
import { withSpan } from '../../infrastructure/observe/tracing/tracing.service.js';

type LockedOrder = {
  id: string;
  customer_id: string;
  status: OrderStatus;
};

type LockedPayment = {
  id: string;
  status: PaymentStatus;
  attempts: number;
  paid_at: Date | null;
  processing_token: string | null;
};

type LockedItem = {
  id: string;
  status: OrderItemStatus;
};

@Injectable()
export class OrderCancelService {
  private readonly logger = new Logger(OrderCancelService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly orderEvents: OrderEventsService,
    private readonly orders: OrdersService,
    @Optional() private readonly metrics?: MetricsService,
  ) {}

  async cancel(orderId: string, requestedByCustomerId: string): Promise<OrderDetailResponseDto> {
    return withSpan(SPAN_ORDER_CANCEL, async (span) => {
      span.setAttribute('order.id', orderId);
      const order = await this.cancelInner(orderId, requestedByCustomerId);
      span.setAttribute('order.status', order.status);
      return order;
    });
  }

  private async cancelInner(orderId: string, requestedByCustomerId: string): Promise<OrderDetailResponseDto> {
    const started = Date.now();
    this.logger.log({
      msg: 'Order cancellation requested',
      context: OrderCancelService.name,
      orderId,
      customerId: requestedByCustomerId,
    });

    try {
      const cancelled = await this.prisma.$transaction((tx) => this.cancelInTransaction(tx, orderId, requestedByCustomerId));
      const order = await this.orders.getById(orderId);
      if (cancelled) {
        this.metrics?.recordOrderTransition('PENDING', 'CANCELLED', new Date(order.createdAt));
      }
      this.logger.log({
        msg: 'Order cancellation completed',
        context: OrderCancelService.name,
        orderId,
        customerId: requestedByCustomerId,
        status: order.status,
        paymentStatus: order.payment?.status ?? null,
        durationMs: Date.now() - started,
      });
      return order;
    } catch (error) {
      if (error instanceof NotFoundException || error instanceof ConflictException) {
        throw error;
      }
      this.logger.error({
        msg: 'Order cancellation failed',
        context: OrderCancelService.name,
        orderId,
        customerId: requestedByCustomerId,
        durationMs: Date.now() - started,
        err: describeError(error),
      });
      throw error;
    }
  }

  private async cancelInTransaction(
    tx: Prisma.TransactionClient,
    orderId: string,
    requestedByCustomerId: string,
  ): Promise<boolean> {
    const orders = await tx.$queryRaw<LockedOrder[]>`
      SELECT id, customer_id, status
      FROM orders
      WHERE id = ${orderId}::uuid
      FOR UPDATE
    `;
    const order = orders[0];
    if (!order) throw new NotFoundException('Order not found');
    await orderCancelTestHooks.afterOrderLock?.();

    const payments = await tx.$queryRaw<LockedPayment[]>`
      SELECT id, status, attempts, paid_at, processing_token
      FROM payments
      WHERE order_id = ${orderId}::uuid
      FOR UPDATE
    `;
    const payment = payments[0];
    await orderCancelTestHooks.afterPaymentLock?.();

    const items = await tx.$queryRaw<LockedItem[]>`
      SELECT id, status
      FROM order_items
      WHERE order_id = ${orderId}::uuid
      ORDER BY id ASC
      FOR UPDATE
    `;
    await orderCancelTestHooks.afterItemLock?.();

    if (order.status === OrderStatus.CANCELLED) {
      this.logger.log({
        msg: 'Duplicate cancellation ignored',
        context: OrderCancelService.name,
        orderId,
        customerId: requestedByCustomerId,
      });
      return false;
    }

    if (!this.isEligible(order, payment, items) || (await this.hasFulfillmentEffects(tx, items))) {
      this.logger.warn({
        msg: 'Cancellation eligibility rejected',
        context: OrderCancelService.name,
        orderId,
        customerId: requestedByCustomerId,
        orderStatus: order.status,
        paymentStatus: payment?.status ?? null,
        paymentAttempts: payment?.attempts ?? null,
      });
      throw new ConflictException('This order cannot be cancelled');
    }
    if (!payment) throw new ConflictException('This order cannot be cancelled');

    const cancelledOrder = await tx.$executeRaw`
      UPDATE orders
      SET status = 'CANCELLED'::order_status, updated_at = NOW()
      WHERE id = ${orderId}::uuid
        AND status = 'PENDING'::order_status
    `;
    const cancelledPayment = await tx.$executeRaw`
      UPDATE payments
      SET
        status = 'CANCELLED'::payment_status,
        processing_token = NULL,
        processing_expires_at = NULL,
        next_retry_at = NULL,
        updated_at = NOW()
      WHERE id = ${payment.id}::uuid
        AND status = 'PENDING'::payment_status
        AND attempts = 0
        AND paid_at IS NULL
        AND processing_token IS NULL
    `;
    const cancelledItems = await tx.$executeRaw`
      UPDATE order_items
      SET status = 'CANCELLED'::order_item_status, updated_at = NOW()
      WHERE order_id = ${orderId}::uuid
        AND status = 'PENDING'::order_item_status
    `;
    if (cancelledOrder !== 1 || cancelledPayment !== 1 || cancelledItems !== items.length) {
      throw new ConflictException('This order cannot be cancelled');
    }
    await orderCancelTestHooks.afterStatusUpdate?.();

    await this.orderEvents.append(
      {
        orderId,
        eventType: OrderEventType.ORDER_CANCELLED,
        previousStatus: OrderStatus.PENDING,
        newStatus: OrderStatus.CANCELLED,
        metadata: {
          paymentId: payment.id,
          requestedByCustomerId,
        },
      },
      tx,
    );
    await orderCancelTestHooks.afterCancelEvent?.();
    return true;
  }

  private isEligible(
    order: LockedOrder,
    payment: LockedPayment | undefined,
    items: LockedItem[],
  ): boolean {
    if (order.status !== OrderStatus.PENDING) return false;
    if (!payment) return false;
    if (payment.status !== PaymentStatus.PENDING) return false;
    if (payment.attempts !== 0) return false;
    if (payment.paid_at !== null) return false;
    if (payment.processing_token !== null) return false;
    if (items.length === 0) return false;
    return items.every((item) => item.status === OrderItemStatus.PENDING);
  }

  private async hasFulfillmentEffects(tx: Prisma.TransactionClient, items: LockedItem[]): Promise<boolean> {
    const itemIds = items.map((item) => item.id);
    if (itemIds.length === 0) return true;
    const [entitlements, activations, reservations, shipments] = await Promise.all([
      tx.digitalEntitlement.count({ where: { orderItemId: { in: itemIds } } }),
      tx.subscriptionActivation.count({ where: { orderItemId: { in: itemIds } } }),
      tx.inventoryReservation.count({ where: { orderItemId: { in: itemIds } } }),
      tx.shipment.count({ where: { orderItemId: { in: itemIds } } }),
    ]);
    return entitlements + activations + reservations + shipments > 0;
  }
}
