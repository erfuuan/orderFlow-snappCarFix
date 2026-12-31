import { randomUUID } from 'node:crypto';
import { Injectable, Logger, Optional } from '@nestjs/common';
import {
  OrderEventType,
  OrderItemStatus,
  OrderStatus,
  PaymentStatus,
  Prisma,
} from '../../database/generated/client.js';
import { PrismaService } from '../../database/prisma.service.js';
import { serializeMoney } from '../../common/money.js';
import { paginated, paginationArgs, type PaginatedResult } from '../../common/pagination.js';
import { isPrismaUniqueViolation } from '../../common/prisma-errors.js';
import { OutboxService } from '../../infrastructure/outbox/services/outbox.service.js';
import { OrderEventsService } from '../order-events/order-events.service.js';
import { MetricsService } from '../../infrastructure/observe/metrics/metrics.service.js';
import {
  FULFILLMENT_EVENT_BY_PRODUCT_TYPE,
  OUTBOX_AGGREGATE_ORDER_ITEM,
  PAYMENT_CONSUMER_NAME,
  PAYMENT_FAILURE_REASON_MAX_LENGTH,
} from './payment.constants.js';
import type { ListPaymentsQueryDto } from './dto/list-payments-query.dto.js';
import type { PaymentListItemDto } from './dto/payment-response.dto.js';

export type PaymentRow = {
  id: string;
  orderId: string;
  amount: bigint;
  status: PaymentStatus;
  reference: string;
  attempts: number;
  reconciliationAttempts: number;
  failureReason: string | null;
  paidAt: Date | null;
  processingToken: string | null;
  processingExpiresAt: Date | null;
  nextRetryAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
};

export type OrderRow = {
  id: string;
  status: OrderStatus;
  failureReason: string | null;
};

export type ClaimedPayment = PaymentRow & { processingToken: string; processingExpiresAt: Date };

export type PaymentContext = {
  payment: PaymentRow;
  order: OrderRow;
};

export type ChargeClaimResult =
  | { kind: 'claimed'; claimed: ClaimedPayment; previousOrderStatus: OrderStatus }
  | { kind: 'already-processed' }
  | { kind: 'terminal'; context: PaymentContext }
  | { kind: 'processing'; context: PaymentContext; leaseValid: boolean }
  | { kind: 'timeout'; context: PaymentContext }
  | { kind: 'ineligible'; context: PaymentContext; reason: string }
  | { kind: 'missing' }
  | { kind: 'mismatch' }
  | { kind: 'attempts-exhausted'; context: PaymentContext };

export type FinalizeResult = 'finalized' | 'ownership-lost' | 'already-terminal';

type LockedPayment = {
  id: string;
  order_id: string;
  amount: bigint | string;
  status: PaymentStatus;
  reference: string;
  attempts: number;
  reconciliation_attempts: number;
  failure_reason: string | null;
  paid_at: Date | null;
  processing_token: string | null;
  processing_expires_at: Date | null;
  next_retry_at: Date | null;
  created_at: Date;
  updated_at: Date;
  lease_valid?: boolean;
  retry_due?: boolean;
};

type LockedOrder = {
  id: string;
  status: OrderStatus;
  failure_reason: string | null;
};

@Injectable()
export class PaymentsService {
  private readonly logger = new Logger(PaymentsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly outbox: OutboxService,
    private readonly orderEvents: OrderEventsService,
    @Optional() private readonly metrics?: MetricsService,
  ) {}

  async list(query: ListPaymentsQueryDto): Promise<PaginatedResult<PaymentListItemDto>> {
    const { skip, take, page, limit } = paginationArgs(query);
    const where: Prisma.PaymentWhereInput = query.status ? { status: query.status } : {};
    const [rows, total] = await Promise.all([
      this.prisma.payment.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip,
        take,
      }),
      this.prisma.payment.count({ where }),
    ]);
    return paginated(
      rows.map((row) => this.toListItem(row)),
      total,
      page,
      limit,
    );
  }

  async hasProcessedMessage(messageId: string): Promise<boolean> {
    const existing = await this.prisma.processedMessage.findUnique({
      where: { consumerName_messageId: { consumerName: PAYMENT_CONSUMER_NAME, messageId } },
    });
    return existing !== null;
  }

  async loadContext(paymentId: string, orderId: string): Promise<PaymentContext | 'missing' | 'mismatch'> {
    const payment = await this.prisma.payment.findUnique({ where: { id: paymentId } });
    if (!payment) return 'missing';
    if (payment.orderId !== orderId) return 'mismatch';
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      select: { id: true, status: true, failureReason: true },
    });
    if (!order) return 'missing';
    return { payment: this.fromPrisma(payment), order };
  }

  /**
   * Atomically claims a PENDING payment for a charge attempt.
   * Locks the order first, then the payment, matching recovery finalization order.
   */
  async claimForCharge(input: {
    paymentId: string;
    orderId: string;
    messageId?: string;
    leaseDurationMs: number;
    maxAttempts: number;
    correlationId: string;
  }): Promise<ChargeClaimResult> {
    const result = await this.prisma.$transaction(async (tx): Promise<ChargeClaimResult> => {
      if (input.messageId && (await this.hasProcessedMessageTx(tx, input.messageId))) {
        return { kind: 'already-processed' };
      }

      const locked = await this.lockOrderAndPayment(tx, input.orderId, input.paymentId);
      if (!locked) return { kind: 'missing' };
      if (locked.payment.orderId !== input.orderId) return { kind: 'mismatch' };

      const context = { payment: locked.payment, order: locked.order };
      if (
        locked.payment.status === PaymentStatus.SUCCEEDED ||
        locked.payment.status === PaymentStatus.FAILED ||
        locked.payment.status === PaymentStatus.CANCELLED
      ) {
        return { kind: 'terminal', context };
      }
      if (locked.order.status === OrderStatus.CANCELLED) {
        return { kind: 'terminal', context };
      }
      if (locked.payment.status === PaymentStatus.TIMEOUT) return { kind: 'timeout', context };
      if (locked.payment.status === PaymentStatus.PROCESSING) {
        return {
          kind: 'processing',
          context,
          leaseValid: locked.leaseValid,
        };
      }
      if (locked.order.status === OrderStatus.FAILED) {
        return { kind: 'ineligible', context, reason: `Order is ${locked.order.status}` };
      }
      if (locked.order.status !== OrderStatus.PENDING && locked.order.status !== OrderStatus.PAYMENT_PROCESSING) {
        return { kind: 'ineligible', context, reason: `Order is ${locked.order.status}` };
      }
      if (locked.payment.attempts >= input.maxAttempts) {
        return { kind: 'attempts-exhausted', context };
      }

      const claimedRows = await tx.$queryRaw<LockedPayment[]>`
        UPDATE payments
        SET
          status = 'PROCESSING'::payment_status,
          attempts = attempts + 1,
          processing_token = gen_random_uuid(),
          processing_expires_at = NOW() + (${input.leaseDurationMs} * INTERVAL '1 millisecond'),
          next_retry_at = NULL,
          updated_at = NOW()
        WHERE id = ${input.paymentId}::uuid
          AND status = 'PENDING'::payment_status
          AND attempts < ${input.maxAttempts}
        RETURNING
          id,
          order_id,
          amount,
          status,
          reference,
          attempts,
          reconciliation_attempts,
          failure_reason,
          paid_at,
          processing_token,
          processing_expires_at,
          next_retry_at,
          created_at,
          updated_at
      `;
      const claimed = claimedRows[0];
      if (!claimed?.processing_token || !claimed.processing_expires_at) {
        const current = await this.lockOrderAndPayment(tx, input.orderId, input.paymentId);
        if (!current) return { kind: 'missing' };
        return this.classifyUnclaimed(current);
      }

      if (locked.order.status === OrderStatus.PENDING) {
        await tx.order.update({
          where: { id: input.orderId },
          data: { status: OrderStatus.PAYMENT_PROCESSING },
        });
        await this.orderEvents.append(
          {
            orderId: input.orderId,
            eventType: OrderEventType.PAYMENT_STARTED,
            previousStatus: OrderStatus.PENDING,
            newStatus: OrderStatus.PAYMENT_PROCESSING,
            metadata: {
              paymentId: input.paymentId,
              attempt: claimed.attempts,
              correlationId: input.correlationId,
            },
          },
          tx,
        );
      }

      return {
        kind: 'claimed',
        claimed: this.toClaimed(claimed),
        previousOrderStatus: locked.order.status,
      };
    });
    if (result.kind === 'claimed' && result.previousOrderStatus === OrderStatus.PENDING) {
      this.metrics?.recordOrderTransition('PENDING', 'PAYMENT_PROCESSING');
    }
    return result;
  }

  async claimRecoverable(
    limit: number,
    leaseDurationMs: number,
    reconciliationMaxAttempts: number,
  ): Promise<ClaimedPayment[]> {
    if (limit <= 0) return [];
    const candidates = await this.prisma.$queryRaw<Array<{ id: string; order_id: string }>>`
      SELECT payment.id, payment.order_id
      FROM payments AS payment
      INNER JOIN orders AS parent ON parent.id = payment.order_id
      WHERE parent.status <> 'CANCELLED'::order_status
        AND payment.status <> 'CANCELLED'::payment_status
        AND (
          (
            payment.status = 'PROCESSING'::payment_status
            AND payment.processing_expires_at <= NOW()
          )
          OR (
            payment.status = 'TIMEOUT'::payment_status
            AND payment.next_retry_at IS NOT NULL
            AND payment.next_retry_at <= NOW()
            AND payment.reconciliation_attempts < ${reconciliationMaxAttempts}
          )
        )
      ORDER BY COALESCE(payment.processing_expires_at, payment.next_retry_at) ASC, payment.id ASC
      LIMIT ${limit}
    `;

    const claimed: ClaimedPayment[] = [];
    for (const candidate of candidates) {
      const row = await this.prisma.$transaction(async (tx) => {
        const locked = await this.lockOrderAndPayment(tx, candidate.order_id, candidate.id);
        if (!locked) return null;
        if (locked.order.status === OrderStatus.CANCELLED) return null;
        if (locked.payment.status === PaymentStatus.CANCELLED) return null;
        const recoverableProcessing =
          locked.payment.status === PaymentStatus.PROCESSING &&
          locked.payment.processingExpiresAt !== null &&
          !locked.leaseValid;
        const recoverableTimeout =
          locked.payment.status === PaymentStatus.TIMEOUT &&
          locked.retryDue &&
          locked.payment.reconciliationAttempts < reconciliationMaxAttempts;
        if (!recoverableProcessing && !recoverableTimeout) return null;

        const rows = await tx.$queryRaw<LockedPayment[]>`
          UPDATE payments
          SET
            status = 'PROCESSING'::payment_status,
            processing_token = gen_random_uuid(),
            processing_expires_at = NOW() + (${leaseDurationMs} * INTERVAL '1 millisecond'),
            next_retry_at = NULL,
            reconciliation_attempts = reconciliation_attempts + 1,
            updated_at = NOW()
          WHERE id = ${candidate.id}::uuid
            AND (
              (
                status = 'PROCESSING'::payment_status
                AND processing_expires_at <= NOW()
              )
              OR (
                status = 'TIMEOUT'::payment_status
                AND next_retry_at IS NOT NULL
                AND next_retry_at <= NOW()
                AND reconciliation_attempts < ${reconciliationMaxAttempts}
              )
            )
          RETURNING
            id,
            order_id,
            amount,
            status,
            reference,
            attempts,
            reconciliation_attempts,
            failure_reason,
            paid_at,
            processing_token,
            processing_expires_at,
            next_retry_at,
            created_at,
            updated_at
        `;
        return rows[0] ?? null;
      });
      if (row?.processing_token && row.processing_expires_at) {
        claimed.push(this.toClaimed(row));
      }
    }
    return claimed;
  }

  async finalizeSuccess(input: {
    paymentId: string;
    orderId: string;
    processingToken: string;
    messageId?: string;
    correlationId: string;
  }  ): Promise<FinalizeResult> {
    try {
      const outcome = await this.prisma.$transaction(async (tx) => {
        const locked = await this.lockOrderAndPayment(tx, input.orderId, input.paymentId);
        if (!locked) return 'ownership-lost';
        if (locked.payment.status === PaymentStatus.SUCCEEDED) return 'already-terminal';
        if (locked.payment.status === PaymentStatus.FAILED) return 'already-terminal';
        if (locked.payment.status === PaymentStatus.CANCELLED) return 'already-terminal';
        if (locked.order.status === OrderStatus.CANCELLED) return 'already-terminal';

        const updated = await tx.$executeRaw`
          UPDATE payments
          SET
            status = 'SUCCEEDED'::payment_status,
            paid_at = NOW(),
            processing_token = NULL,
            processing_expires_at = NULL,
            next_retry_at = NULL,
            failure_reason = NULL,
            updated_at = NOW()
          WHERE id = ${input.paymentId}::uuid
            AND status = 'PROCESSING'::payment_status
            AND processing_token = ${input.processingToken}::uuid
            AND processing_expires_at > NOW()
        `;
        if (updated !== 1) return 'ownership-lost';

        if (locked.order.status !== OrderStatus.PAYMENT_PROCESSING && locked.order.status !== OrderStatus.PENDING) {
          throw new Error(`Order ${input.orderId} cannot move to PAID from ${locked.order.status}`);
        }

        await tx.order.update({
          where: { id: input.orderId },
          data: { status: OrderStatus.PAID, failureReason: null },
        });
        await this.orderEvents.append(
          {
            orderId: input.orderId,
            eventType: OrderEventType.PAYMENT_SUCCEEDED,
            previousStatus: locked.order.status,
            newStatus: OrderStatus.PAID,
            metadata: { paymentId: input.paymentId, correlationId: input.correlationId },
          },
          tx,
        );

        const items = await tx.orderItem.findMany({
          where: { orderId: input.orderId },
          select: { id: true, productType: true, status: true },
        });
        for (const item of items) {
          if (item.status !== OrderItemStatus.PENDING) {
            throw new Error(`Order item ${item.id} is ${item.status} and cannot start fulfillment`);
          }
          const eventType = FULFILLMENT_EVENT_BY_PRODUCT_TYPE[item.productType];
          const existing = await tx.outboxEvent.findFirst({
            where: {
              aggregateType: OUTBOX_AGGREGATE_ORDER_ITEM,
              aggregateId: item.id,
              eventType,
            },
            select: { id: true },
          });
          if (existing) continue;
          await this.outbox.insert(
            {
              eventId: randomUUID(),
              eventType,
              aggregateType: OUTBOX_AGGREGATE_ORDER_ITEM,
              aggregateId: item.id,
              payload: { orderId: input.orderId, orderItemId: item.id, expectedAttempts: 0 },
            },
            tx,
          );
        }

        if (input.messageId) await this.insertProcessedMessage(tx, input.messageId);
        return 'finalized';
      });
      if (outcome === 'finalized') {
        this.metrics?.recordPaymentCommit('succeeded', false);
        this.metrics?.recordOrderTransition('PAYMENT_PROCESSING', 'PAID');
      }
      return outcome;
    } catch (error) {
      if (input.messageId && isPrismaUniqueViolation(error)) {
        return this.classifyFinalizeConflict(input.paymentId);
      }
      throw error;
    }
  }

  async finalizeFailure(input: {
    paymentId: string;
    orderId: string;
    processingToken: string;
    reason: string;
    messageId?: string;
    correlationId: string;
  }): Promise<FinalizeResult> {
    const reason = sanitizePaymentReason(input.reason);
    try {
      const outcome = await this.prisma.$transaction(async (tx) => {
        const locked = await this.lockOrderAndPayment(tx, input.orderId, input.paymentId);
        if (!locked) return 'ownership-lost';
        if (
          locked.payment.status === PaymentStatus.SUCCEEDED ||
          locked.payment.status === PaymentStatus.FAILED ||
          locked.payment.status === PaymentStatus.CANCELLED ||
          locked.order.status === OrderStatus.CANCELLED
        ) {
          return 'already-terminal';
        }

        const updated = await tx.$executeRaw`
          UPDATE payments
          SET
            status = 'FAILED'::payment_status,
            failure_reason = ${reason},
            processing_token = NULL,
            processing_expires_at = NULL,
            next_retry_at = NULL,
            updated_at = NOW()
          WHERE id = ${input.paymentId}::uuid
            AND status = 'PROCESSING'::payment_status
            AND processing_token = ${input.processingToken}::uuid
            AND processing_expires_at > NOW()
        `;
        if (updated !== 1) return 'ownership-lost';

        const items = await tx.orderItem.findMany({
          where: { orderId: input.orderId },
          select: { id: true, status: true },
        });
        for (const item of items) {
          if (item.status !== OrderItemStatus.PENDING && item.status !== OrderItemStatus.CANCELLED) {
            throw new Error(`Order item ${item.id} is ${item.status} and cannot be cancelled after payment failure`);
          }
        }
        await tx.orderItem.updateMany({
          where: { orderId: input.orderId, status: OrderItemStatus.PENDING },
          data: { status: OrderItemStatus.CANCELLED, failureReason: reason },
        });
        await tx.order.update({
          where: { id: input.orderId },
          data: { status: OrderStatus.FAILED, failureReason: reason },
        });
        await this.orderEvents.append(
          {
            orderId: input.orderId,
            eventType: OrderEventType.PAYMENT_FAILED,
            previousStatus: locked.order.status,
            newStatus: OrderStatus.FAILED,
            metadata: { paymentId: input.paymentId, correlationId: input.correlationId, reason },
          },
          tx,
        );
        await this.orderEvents.append(
          {
            orderId: input.orderId,
            eventType: OrderEventType.ORDER_FAILED,
            previousStatus: locked.order.status,
            newStatus: OrderStatus.FAILED,
            metadata: { paymentId: input.paymentId, correlationId: input.correlationId, reason },
          },
          tx,
        );
        if (input.messageId) await this.insertProcessedMessage(tx, input.messageId);
        return 'finalized';
      });
      if (outcome === 'finalized') {
        const order = await this.prisma.order.findUnique({
          where: { id: input.orderId },
          select: { createdAt: true, status: true },
        });
        this.metrics?.recordPaymentCommit('failed', false);
        if (order) this.metrics?.recordOrderTransition('PAYMENT_PROCESSING', order.status, order.createdAt);
      }
      return outcome;
    } catch (error) {
      if (input.messageId && isPrismaUniqueViolation(error)) {
        return this.classifyFinalizeConflict(input.paymentId);
      }
      throw error;
    }
  }

  async persistTimeout(input: {
    paymentId: string;
    orderId: string;
    processingToken: string;
    retryDelayMs: number;
    correlationId: string;
    reconciliation: boolean;
  }): Promise<FinalizeResult> {
    const outcome = await this.prisma.$transaction(async (tx) => {
      const locked = await this.lockOrderAndPayment(tx, input.orderId, input.paymentId);
      if (!locked) return 'ownership-lost';
      if (
        locked.payment.status === PaymentStatus.SUCCEEDED ||
        locked.payment.status === PaymentStatus.FAILED ||
        locked.payment.status === PaymentStatus.CANCELLED ||
        locked.order.status === OrderStatus.CANCELLED
      ) {
        return 'already-terminal';
      }

      const updated = await tx.$executeRaw`
        UPDATE payments
        SET
          status = 'TIMEOUT'::payment_status,
          failure_reason = 'payment provider timed out',
          processing_token = NULL,
          processing_expires_at = NULL,
          next_retry_at = NOW() + (${input.retryDelayMs} * INTERVAL '1 millisecond'),
          updated_at = NOW()
        WHERE id = ${input.paymentId}::uuid
          AND status = 'PROCESSING'::payment_status
          AND processing_token = ${input.processingToken}::uuid
          AND processing_expires_at > NOW()
      `;
      if (updated !== 1) return 'ownership-lost';

      await this.orderEvents.append(
        {
          orderId: input.orderId,
          eventType: input.reconciliation ? OrderEventType.RETRY_SCHEDULED : OrderEventType.PAYMENT_TIMEOUT,
          previousStatus: locked.order.status,
          newStatus: locked.order.status,
          metadata: {
            paymentId: input.paymentId,
            correlationId: input.correlationId,
            reconciliationAttempts: locked.payment.reconciliationAttempts,
          },
        },
        tx,
      );
      return 'finalized';
    });
    if (outcome === 'finalized') {
      this.metrics?.recordPaymentCommit('timeout', input.reconciliation);
    }
    return outcome;
  }

  async exhaustReconciliation(input: {
    paymentId: string;
    orderId: string;
    processingToken: string;
    correlationId: string;
  }): Promise<FinalizeResult> {
    const reason = 'payment reconciliation exhausted; outcome remains unknown';
    const outcome = await this.prisma.$transaction(async (tx) => {
      const locked = await this.lockOrderAndPayment(tx, input.orderId, input.paymentId);
      if (!locked) return 'ownership-lost';
      const updated = await tx.$executeRaw`
        UPDATE payments
        SET
          status = 'TIMEOUT'::payment_status,
          failure_reason = ${reason},
          processing_token = NULL,
          processing_expires_at = NULL,
          next_retry_at = NULL,
          updated_at = NOW()
        WHERE id = ${input.paymentId}::uuid
          AND status = 'PROCESSING'::payment_status
          AND processing_token = ${input.processingToken}::uuid
          AND processing_expires_at > NOW()
      `;
      if (updated !== 1) return 'ownership-lost';
      this.logger.error({
        msg: 'Payment reconciliation exhausted',
        context: PaymentsService.name,
        paymentId: input.paymentId,
        orderId: input.orderId,
        correlationId: input.correlationId,
        errorCode: 'RECONCILIATION_EXHAUSTED',
      });
      return 'finalized';
    });
    if (outcome === 'finalized') {
      this.metrics?.recordPaymentCommit('exhausted', true);
    }
    return outcome;
  }

  async recordTerminalMessage(messageId: string): Promise<void> {
    try {
      await this.prisma.processedMessage.create({
        data: { consumerName: PAYMENT_CONSUMER_NAME, messageId },
      });
    } catch (error) {
      if (!isPrismaUniqueViolation(error)) throw error;
    }
  }

  /**
   * Claims PENDING payments whose request is no longer available on RabbitMQ.
   * Uses the same charge claim path as the consumer so a late delivery cannot double-charge.
   */
  async claimStalePending(limit: number, minAgeMs: number): Promise<Array<{ paymentId: string; orderId: string }>> {
    if (limit <= 0) return [];
    return this.prisma.$queryRaw<Array<{ paymentId: string; orderId: string }>>`
      SELECT payment.id AS "paymentId", payment.order_id AS "orderId"
      FROM payments AS payment
      INNER JOIN orders AS parent ON parent.id = payment.order_id
      WHERE payment.status = 'PENDING'::payment_status
        AND parent.status = 'PENDING'::order_status
        AND payment.created_at <= NOW() - (${minAgeMs} * INTERVAL '1 millisecond')
      ORDER BY payment.created_at ASC, payment.id ASC
      LIMIT ${limit}
    `;
  }

  async collectUnresolvedCount(): Promise<number> {
    return this.prisma.payment.count({
      where: {
        status: PaymentStatus.TIMEOUT,
        nextRetryAt: null,
      },
    });
  }

  private async lockOrderAndPayment(
    tx: Prisma.TransactionClient,
    orderId: string,
    paymentId: string,
  ): Promise<(PaymentContext & { leaseValid: boolean; retryDue: boolean }) | null> {
    const orders = await tx.$queryRaw<LockedOrder[]>`
      SELECT id, status, failure_reason
      FROM orders
      WHERE id = ${orderId}::uuid
      FOR UPDATE
    `;
    const payments = await tx.$queryRaw<LockedPayment[]>`
      SELECT
        id, order_id, amount, status, reference, attempts, reconciliation_attempts,
        failure_reason, paid_at, processing_token, processing_expires_at, next_retry_at,
        created_at, updated_at,
        (processing_expires_at IS NOT NULL AND processing_expires_at > NOW()) AS lease_valid,
        (next_retry_at IS NOT NULL AND next_retry_at <= NOW()) AS retry_due
      FROM payments
      WHERE id = ${paymentId}::uuid
      FOR UPDATE
    `;
    const order = orders[0];
    const payment = payments[0];
    if (!order || !payment) return null;
    return {
      order: { id: order.id, status: order.status, failureReason: order.failure_reason },
      payment: this.fromLocked(payment),
      leaseValid: Boolean(payment.lease_valid),
      retryDue: Boolean(payment.retry_due),
    };
  }

  private classifyUnclaimed(context: PaymentContext & { leaseValid: boolean }): ChargeClaimResult {
    if (
      context.payment.status === PaymentStatus.SUCCEEDED ||
      context.payment.status === PaymentStatus.FAILED ||
      context.payment.status === PaymentStatus.CANCELLED ||
      context.order.status === OrderStatus.CANCELLED
    ) {
      return { kind: 'terminal', context };
    }
    if (context.payment.status === PaymentStatus.TIMEOUT) return { kind: 'timeout', context };
    if (context.payment.status === PaymentStatus.PROCESSING) {
      return {
        kind: 'processing',
        context,
        leaseValid: context.leaseValid,
      };
    }
    return { kind: 'attempts-exhausted', context };
  }

  private async classifyFinalizeConflict(paymentId: string): Promise<FinalizeResult> {
    const payment = await this.prisma.payment.findUnique({
      where: { id: paymentId },
      select: { status: true },
    });
    if (
      payment?.status === PaymentStatus.SUCCEEDED ||
      payment?.status === PaymentStatus.FAILED ||
      payment?.status === PaymentStatus.CANCELLED
    ) {
      return 'already-terminal';
    }
    return 'ownership-lost';
  }

  private async hasProcessedMessageTx(tx: Prisma.TransactionClient, messageId: string): Promise<boolean> {
    const existing = await tx.processedMessage.findUnique({
      where: { consumerName_messageId: { consumerName: PAYMENT_CONSUMER_NAME, messageId } },
    });
    return existing !== null;
  }

  private async insertProcessedMessage(tx: Prisma.TransactionClient, messageId: string): Promise<void> {
    await tx.processedMessage.create({
      data: { consumerName: PAYMENT_CONSUMER_NAME, messageId },
    });
  }

  private fromPrisma(payment: {
    id: string;
    orderId: string;
    amount: bigint;
    status: PaymentStatus;
    reference: string;
    attempts: number;
    reconciliationAttempts: number;
    failureReason: string | null;
    paidAt: Date | null;
    processingToken: string | null;
    processingExpiresAt: Date | null;
    nextRetryAt: Date | null;
    createdAt: Date;
    updatedAt: Date;
  }): PaymentRow {
    return { ...payment };
  }

  private fromLocked(row: LockedPayment): PaymentRow {
    return {
      id: row.id,
      orderId: row.order_id,
      amount: asBigInt(row.amount),
      status: row.status,
      reference: row.reference,
      attempts: row.attempts,
      reconciliationAttempts: row.reconciliation_attempts,
      failureReason: row.failure_reason,
      paidAt: row.paid_at,
      processingToken: row.processing_token,
      processingExpiresAt: row.processing_expires_at,
      nextRetryAt: row.next_retry_at,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  private toClaimed(row: LockedPayment): ClaimedPayment {
    const payment = this.fromLocked(row);
    if (!payment.processingToken || !payment.processingExpiresAt) {
      throw new Error('Claimed payment is missing ownership fields');
    }
    return { ...payment, processingToken: payment.processingToken, processingExpiresAt: payment.processingExpiresAt };
  }

  private toListItem(row: {
    id: string;
    orderId: string;
    amount: bigint;
    status: PaymentStatus;
    reference: string;
    attempts: number;
    reconciliationAttempts: number;
    failureReason: string | null;
    paidAt: Date | null;
    nextRetryAt: Date | null;
    createdAt: Date;
    updatedAt: Date;
  }): PaymentListItemDto {
    return {
      id: row.id,
      orderId: row.orderId,
      amount: serializeMoney(row.amount),
      status: row.status,
      reference: row.reference,
      attempts: row.attempts,
      reconciliationAttempts: row.reconciliationAttempts,
      failureReason: row.failureReason,
      paidAt: row.paidAt?.toISOString() ?? null,
      nextRetryAt: row.nextRetryAt?.toISOString() ?? null,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }
}

export function sanitizePaymentReason(reason: string, maxLength = PAYMENT_FAILURE_REASON_MAX_LENGTH): string {
  return reason.replace(/\s+/g, ' ').trim().slice(0, maxLength) || 'payment failed';
}

function asBigInt(value: bigint | string): bigint {
  return typeof value === 'bigint' ? value : BigInt(value);
}
