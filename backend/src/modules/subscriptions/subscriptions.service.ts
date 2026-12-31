import { Injectable, NotFoundException } from '@nestjs/common';
import {
  PaymentStatus,
  Prisma,
  ProductType,
  SubscriptionStatus,
} from '../../database/generated/client.js';
import { PrismaService } from '../../database/prisma.service.js';
import { paginated, paginationArgs, type PaginatedResult } from '../../common/pagination.js';
import { FulfillmentService, OwnershipLostError } from '../fulfillment/fulfillment.service.js';
import type { ListSubscriptionActivationsQueryDto } from './dto/list-subscription-activations-query.dto.js';
import type { ListSubscriptionsQueryDto } from './dto/list-subscriptions-query.dto.js';
import type {
  SubscriptionActivationDto,
  SubscriptionDetailDto,
  SubscriptionListItemDto,
} from './dto/subscription-response.dto.js';

export type SubscriptionActivationType = 'INITIAL_ACTIVATION' | 'EXTENSION' | 'REACTIVATION';

export class PermanentSubscriptionFulfillmentError extends Error {
  readonly permanent = true;

  constructor(
    message: string,
    readonly errorCode: string,
  ) {
    super(message);
    this.name = 'PermanentSubscriptionFulfillmentError';
  }
}

export type AppliedSubscriptionPurchase = {
  subscriptionId: string;
  subscriptionActivationId: string;
  activationType: SubscriptionActivationType;
  durationDays: number;
  previousExpiresAt: Date | null;
  newExpiresAt: Date;
  customerId: string;
  productId: string;
  alreadyApplied: boolean;
};

type LockedSubscription = {
  id: string;
  customer_id: string;
  product_id: string;
  status: SubscriptionStatus;
  starts_at: Date;
  expires_at: Date;
};

type DatabaseClock = {
  now: Date;
  expired: boolean;
};

@Injectable()
export class SubscriptionsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly fulfillment: FulfillmentService,
  ) {}

  async list(query: ListSubscriptionsQueryDto): Promise<PaginatedResult<SubscriptionListItemDto>> {
    const { skip, take, page, limit } = paginationArgs(query);
    const rows = await this.prisma.$queryRaw<
      Array<{
        id: string;
        customer_id: string;
        customer_name: string;
        product_id: string;
        product_name: string;
        status: SubscriptionStatus;
        effective_status: SubscriptionStatus;
        starts_at: Date;
        expires_at: Date;
        remaining_validity_ms: bigint | number;
        activation_count: number;
        created_at: Date;
        updated_at: Date;
        total: bigint | number;
      }>
    >`
      WITH filtered AS (
        SELECT
          s.id,
          s.customer_id,
          (c.first_name || ' ' || c.last_name) AS customer_name,
          s.product_id,
          p.name AS product_name,
          s.status,
          CASE
            WHEN s.status = 'CANCELLED'::subscription_status THEN 'CANCELLED'::subscription_status
            WHEN s.expires_at <= NOW() THEN 'EXPIRED'::subscription_status
            ELSE 'ACTIVE'::subscription_status
          END AS effective_status,
          s.starts_at,
          s.expires_at,
          GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (s.expires_at - NOW())) * 1000))::bigint AS remaining_validity_ms,
          (
            SELECT COUNT(*)::int
            FROM subscription_activations a
            WHERE a.subscription_id = s.id
          ) AS activation_count,
          s.created_at,
          s.updated_at
        FROM subscriptions s
        INNER JOIN customers c ON c.id = s.customer_id
        INNER JOIN products p ON p.id = s.product_id
        WHERE (${query.customerId ?? null}::uuid IS NULL OR s.customer_id = ${query.customerId ?? null}::uuid)
          AND (${query.productId ?? null}::uuid IS NULL OR s.product_id = ${query.productId ?? null}::uuid)
      )
      SELECT *, COUNT(*) OVER() AS total
      FROM filtered
      WHERE (${query.status ?? null}::subscription_status IS NULL OR effective_status = ${query.status ?? null}::subscription_status)
      ORDER BY created_at DESC, id DESC
      LIMIT ${take} OFFSET ${skip}
    `;
    const total = Number(rows[0]?.total ?? 0);
    return paginated(
      rows.map((row) => this.toListItem(row)),
      total,
      page,
      limit,
    );
  }

  async getById(id: string): Promise<SubscriptionDetailDto> {
    const rows = await this.prisma.$queryRaw<
      Array<{
        id: string;
        customer_id: string;
        customer_name: string;
        customer_first_name: string;
        customer_last_name: string;
        product_id: string;
        product_name: string;
        product_type: ProductType;
        status: SubscriptionStatus;
        effective_status: SubscriptionStatus;
        starts_at: Date;
        expires_at: Date;
        remaining_validity_ms: bigint | number;
        activation_count: number;
        created_at: Date;
        updated_at: Date;
      }>
    >`
      SELECT
        s.id,
        s.customer_id,
        (c.first_name || ' ' || c.last_name) AS customer_name,
        c.first_name AS customer_first_name,
        c.last_name AS customer_last_name,
        s.product_id,
        p.name AS product_name,
        p.type AS product_type,
        s.status,
        CASE
          WHEN s.status = 'CANCELLED'::subscription_status THEN 'CANCELLED'::subscription_status
          WHEN s.expires_at <= NOW() THEN 'EXPIRED'::subscription_status
          ELSE 'ACTIVE'::subscription_status
        END AS effective_status,
        s.starts_at,
        s.expires_at,
        GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (s.expires_at - NOW())) * 1000))::bigint AS remaining_validity_ms,
        (
          SELECT COUNT(*)::int
          FROM subscription_activations a
          WHERE a.subscription_id = s.id
        ) AS activation_count,
        s.created_at,
        s.updated_at
      FROM subscriptions s
      INNER JOIN customers c ON c.id = s.customer_id
      INNER JOIN products p ON p.id = s.product_id
      WHERE s.id = ${id}::uuid
    `;
    const row = rows[0];
    if (!row) throw new NotFoundException('Subscription not found');
    const listItem = this.toListItem(row);
    return {
      id: listItem.id,
      customerId: listItem.customerId,
      customerName: listItem.customerName,
      productId: listItem.productId,
      productName: listItem.productName,
      status: listItem.status,
      startsAt: listItem.startsAt,
      expiresAt: listItem.expiresAt,
      remainingValidityMs: listItem.remainingValidityMs,
      activationCount: listItem.activationCount,
      createdAt: listItem.createdAt,
      updatedAt: listItem.updatedAt,
      customer: { id: row.customer_id, firstName: row.customer_first_name, lastName: row.customer_last_name },
      product: { id: row.product_id, name: row.product_name, type: row.product_type },
    };
  }

  async listActivations(
    subscriptionId: string,
    query: ListSubscriptionActivationsQueryDto,
  ): Promise<PaginatedResult<SubscriptionActivationDto>> {
    const existing = await this.prisma.subscription.findUnique({ where: { id: subscriptionId }, select: { id: true } });
    if (!existing) throw new NotFoundException('Subscription not found');
    const { skip, take, page, limit } = paginationArgs(query);
    const [rows, total] = await Promise.all([
      this.prisma.subscriptionActivation.findMany({
        where: { subscriptionId },
        include: { orderItem: { select: { orderId: true } } },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip,
        take,
      }),
      this.prisma.subscriptionActivation.count({ where: { subscriptionId } }),
    ]);
    return paginated(
      rows.map((row) => ({
        id: row.id,
        subscriptionId: row.subscriptionId,
        orderId: row.orderItem.orderId,
        orderItemId: row.orderItemId,
        durationDays: row.durationDays,
        previousExpiresAt: row.previousExpiresAt?.toISOString() ?? null,
        newExpiresAt: row.newExpiresAt.toISOString(),
        createdAt: row.createdAt.toISOString(),
      })),
      total,
      page,
      limit,
    );
  }

  /**
   * Creates, extends or reactivates the unique customer/product subscription.
   * All reads and writes use the caller transaction and PostgreSQL time.
   */
  async applyPurchase(
    tx: Prisma.TransactionClient,
    input: { orderId: string; orderItemId: string; processingToken: string },
  ): Promise<AppliedSubscriptionPurchase> {
    const locked = await this.fulfillment.lockOrderPaymentAndItem(tx, input.orderId, input.orderItemId);
    if (!locked) {
      throw new PermanentSubscriptionFulfillmentError('Order item does not belong to the order', 'INVALID_RELATIONSHIP');
    }
    if (!locked.leaseValid || locked.item.processingToken !== input.processingToken) {
      throw new OwnershipLostError();
    }

    const item = await tx.orderItem.findUnique({
      where: { id: input.orderItemId },
      select: {
        id: true,
        orderId: true,
        productId: true,
        productType: true,
        quantity: true,
        status: true,
        subscriptionDurationDays: true,
        processingToken: true,
        processingExpiresAt: true,
      },
    });
    if (!item || item.orderId !== input.orderId) {
      throw new PermanentSubscriptionFulfillmentError('Order item does not belong to the order', 'INVALID_RELATIONSHIP');
    }
    if (item.productType !== ProductType.SUBSCRIPTION) {
      throw new PermanentSubscriptionFulfillmentError('Order item is not SUBSCRIPTION', 'INVALID_PRODUCT_TYPE');
    }
    if (item.quantity !== 1) {
      throw new PermanentSubscriptionFulfillmentError('SUBSCRIPTION items must have quantity 1', 'INVALID_QUANTITY');
    }
    if (!item.subscriptionDurationDays || item.subscriptionDurationDays < 1) {
      throw new PermanentSubscriptionFulfillmentError(
        'Purchased subscription duration snapshot is missing or invalid',
        'INVALID_DURATION',
      );
    }

    const ownership = await tx.$queryRaw<Array<{ owned: boolean }>>`
      SELECT (
        status = 'PROCESSING'::order_item_status
        AND processing_token = ${input.processingToken}::uuid
        AND processing_expires_at > NOW()
      ) AS owned
      FROM order_items
      WHERE id = ${input.orderItemId}::uuid
    `;
    if (!ownership[0]?.owned) throw new OwnershipLostError();

    const order = await tx.order.findUnique({
      where: { id: input.orderId },
      select: { id: true, customerId: true, payment: { select: { status: true } } },
    });
    if (!order) {
      throw new PermanentSubscriptionFulfillmentError('Order was not found', 'INVALID_RELATIONSHIP');
    }
    if (order.payment?.status !== PaymentStatus.SUCCEEDED) {
      throw new PermanentSubscriptionFulfillmentError('Order payment is not successful', 'PAYMENT_NOT_SUCCESSFUL');
    }

    const durationDays = item.subscriptionDurationDays;
    const existingActivation = await tx.subscriptionActivation.findUnique({
      where: { orderItemId: item.id },
      include: { subscription: true },
    });
    if (existingActivation) {
      this.assertMatchingActivation(existingActivation, {
        orderItemId: item.id,
        customerId: order.customerId,
        productId: item.productId,
        durationDays,
      });
      return {
        subscriptionId: existingActivation.subscriptionId,
        subscriptionActivationId: existingActivation.id,
        activationType: this.inferActivationType(existingActivation.previousExpiresAt, existingActivation.subscription.status),
        durationDays: existingActivation.durationDays,
        previousExpiresAt: existingActivation.previousExpiresAt,
        newExpiresAt: existingActivation.newExpiresAt,
        customerId: order.customerId,
        productId: item.productId,
        alreadyApplied: true,
      };
    }

    const inserted = await tx.$queryRaw<LockedSubscription[]>`
      INSERT INTO subscriptions (
        id, customer_id, product_id, status, starts_at, expires_at, created_at, updated_at
      )
      VALUES (
        gen_random_uuid(),
        ${order.customerId}::uuid,
        ${item.productId}::uuid,
        'ACTIVE'::subscription_status,
        NOW(),
        NOW() + (${durationDays} * INTERVAL '24 hours'),
        NOW(),
        NOW()
      )
      ON CONFLICT (customer_id, product_id) DO NOTHING
      RETURNING id, customer_id, product_id, status, starts_at, expires_at
    `;

    let subscription = inserted[0];
    let activationType: SubscriptionActivationType = 'INITIAL_ACTIVATION';
    let previousExpiresAt: Date | null = null;
    let newExpiresAt: Date;

    if (subscription) {
      newExpiresAt = subscription.expires_at;
    } else {
      const existing = await tx.$queryRaw<LockedSubscription[]>`
        SELECT id, customer_id, product_id, status, starts_at, expires_at
        FROM subscriptions
        WHERE customer_id = ${order.customerId}::uuid
          AND product_id = ${item.productId}::uuid
        FOR UPDATE
      `;
      subscription = existing[0];
      if (!subscription) {
        throw new PermanentSubscriptionFulfillmentError(
          'Subscription row disappeared after a conflicting insert',
          'INCONSISTENT_SUBSCRIPTION',
        );
      }
      previousExpiresAt = subscription.expires_at;
      const clock = await this.readClock(tx, subscription.expires_at);
      if (subscription.status === SubscriptionStatus.CANCELLED || clock.expired) {
        activationType = 'REACTIVATION';
        const updated = await tx.$queryRaw<LockedSubscription[]>`
          UPDATE subscriptions
          SET
            status = 'ACTIVE'::subscription_status,
            starts_at = NOW(),
            expires_at = NOW() + (${durationDays} * INTERVAL '24 hours'),
            updated_at = NOW()
          WHERE id = ${subscription.id}::uuid
          RETURNING id, customer_id, product_id, status, starts_at, expires_at
        `;
        subscription = updated[0] ?? subscription;
        newExpiresAt = subscription.expires_at;
      } else {
        activationType = 'EXTENSION';
        const updated = await tx.$queryRaw<LockedSubscription[]>`
          UPDATE subscriptions
          SET
            status = 'ACTIVE'::subscription_status,
            expires_at = expires_at + (${durationDays} * INTERVAL '24 hours'),
            updated_at = NOW()
          WHERE id = ${subscription.id}::uuid
          RETURNING id, customer_id, product_id, status, starts_at, expires_at
        `;
        subscription = updated[0] ?? subscription;
        newExpiresAt = subscription.expires_at;
      }
    }

    const created = await tx.subscriptionActivation.create({
      data: {
        subscriptionId: subscription.id,
        orderItemId: item.id,
        durationDays,
        previousExpiresAt,
        newExpiresAt,
      },
    });

    return {
      subscriptionId: subscription.id,
      subscriptionActivationId: created.id,
      activationType,
      durationDays,
      previousExpiresAt,
      newExpiresAt,
      customerId: order.customerId,
      productId: item.productId,
      alreadyApplied: false,
    };
  }

  async assertCompletedActivation(
    orderItemId: string,
    customerId: string,
    productId: string,
    durationDays: number | null,
  ): Promise<AppliedSubscriptionPurchase> {
    const existing = await this.prisma.subscriptionActivation.findUnique({
      where: { orderItemId },
      include: { subscription: true },
    });
    if (!existing) {
      throw new PermanentSubscriptionFulfillmentError(
        'Completed subscription item is missing its activation',
        'INCONSISTENT_ACTIVATION',
      );
    }
    if (!durationDays || durationDays < 1) {
      throw new PermanentSubscriptionFulfillmentError(
        'Purchased subscription duration snapshot is missing or invalid',
        'INVALID_DURATION',
      );
    }
    this.assertMatchingActivation(existing, { orderItemId, customerId, productId, durationDays });
    return {
      subscriptionId: existing.subscriptionId,
      subscriptionActivationId: existing.id,
      activationType: this.inferActivationType(existing.previousExpiresAt, existing.subscription.status),
      durationDays: existing.durationDays,
      previousExpiresAt: existing.previousExpiresAt,
      newExpiresAt: existing.newExpiresAt,
      customerId,
      productId,
      alreadyApplied: true,
    };
  }

  private async readClock(tx: Prisma.TransactionClient, expiresAt: Date): Promise<DatabaseClock> {
    const rows = await tx.$queryRaw<DatabaseClock[]>`
      SELECT NOW() AS now, (${expiresAt}::timestamptz <= NOW()) AS expired
    `;
    const clock = rows[0];
    if (!clock) throw new Error('PostgreSQL clock query returned no rows');
    return clock;
  }

  private assertMatchingActivation(
    activation: {
      orderItemId: string;
      durationDays: number;
      previousExpiresAt: Date | null;
      newExpiresAt: Date;
      subscription: { customerId: string; productId: string };
    },
    expected: { orderItemId: string; customerId: string; productId: string; durationDays: number },
  ): void {
    if (
      activation.orderItemId !== expected.orderItemId ||
      activation.subscription.customerId !== expected.customerId ||
      activation.subscription.productId !== expected.productId ||
      activation.durationDays !== expected.durationDays
    ) {
      throw new PermanentSubscriptionFulfillmentError(
        'Existing subscription activation does not match the purchased item',
        'INCONSISTENT_ACTIVATION',
      );
    }
    if (Number.isNaN(activation.newExpiresAt.getTime())) {
      throw new PermanentSubscriptionFulfillmentError(
        'Existing subscription activation history is internally inconsistent',
        'INCONSISTENT_ACTIVATION',
      );
    }
  }

  private inferActivationType(
    previousExpiresAt: Date | null,
    status: SubscriptionStatus,
  ): SubscriptionActivationType {
    if (!previousExpiresAt) return 'INITIAL_ACTIVATION';
    if (status === SubscriptionStatus.CANCELLED) return 'REACTIVATION';
    return 'EXTENSION';
  }

  private toListItem(row: {
    id: string;
    customer_id: string;
    customer_name: string;
    product_id: string;
    product_name: string;
    effective_status: SubscriptionStatus;
    starts_at: Date;
    expires_at: Date;
    remaining_validity_ms: bigint | number;
    activation_count: number;
    created_at: Date;
    updated_at: Date;
  }): SubscriptionListItemDto {
    return {
      id: row.id,
      customerId: row.customer_id,
      customerName: row.customer_name,
      productId: row.product_id,
      productName: row.product_name,
      status: row.effective_status,
      startsAt: row.starts_at.toISOString(),
      expiresAt: row.expires_at.toISOString(),
      remainingValidityMs: Number(row.remaining_validity_ms),
      activationCount: row.activation_count,
      createdAt: row.created_at.toISOString(),
      updatedAt: row.updated_at.toISOString(),
    };
  }
}