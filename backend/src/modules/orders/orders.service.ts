import { createHash, randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  OrderEventType,
  OrderItemStatus,
  OrderStatus,
  PaymentStatus,
  Prisma,
  ProductStatus,
  ProductType,
} from '../../database/generated/client.js';
import { PrismaService } from '../../database/prisma.service.js';
import { addMoney, multiplyMoney, serializeMoney } from '../../common/money.js';
import { paginated, paginationArgs, type PaginatedResult } from '../../common/pagination.js';
import { isPrismaUniqueViolation, uniqueConstraintMatches } from '../../common/prisma-errors.js';
import { OutboxService } from '../../infrastructure/outbox/services/outbox.service.js';
import { MetricsService } from '../../infrastructure/observe/metrics/metrics.service.js';
import {
  SPAN_ORDER_CREATE,
  SPAN_ORDER_IDEMPOTENCY,
  SPAN_ORDER_PERSIST,
  SPAN_ORDER_VALIDATE,
} from '../../infrastructure/observe/tracing/tracing.constants.js';
import { withSpan } from '../../infrastructure/observe/tracing/tracing.service.js';
import {
  OUTBOX_AGGREGATE_PAYMENT,
  OUTBOX_EVENT_PAYMENT_REQUESTED,
} from '../../infrastructure/outbox/outbox.constants.js';
import { IDEMPOTENCY_KEY_MAX, type CreateOrderDto } from './dto/create-order.dto.js';
import type { ListOrdersQueryDto } from './dto/list-orders-query.dto.js';
import type {
  OrderCreatedResponseDto,
  OrderDetailResponseDto,
  OrderListItemDto,
} from './dto/order-response.dto.js';

type CreateOrderInput = CreateOrderDto & { customerId: string };

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SUPPORTED_PRODUCT_TYPES = new Set<ProductType>([ProductType.DIGITAL, ProductType.SUBSCRIPTION, ProductType.PHYSICAL]);

function jsonObject(value: Prisma.JsonValue | null): Record<string, unknown> | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  return value;
}

export type CreateOrderResult = {
  created: boolean;
  order: OrderCreatedResponseDto;
};

export type CreateOrderContext = {
  correlationId?: string;
};

@Injectable()
export class OrdersService {
  private readonly logger = new Logger(OrdersService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly outbox: OutboxService,
    @Optional() private readonly config?: ConfigService,
    @Optional() private readonly metrics?: MetricsService,
  ) {}

  async create(
    dto: CreateOrderInput,
    idempotencyKeyHeader: string | undefined,
    context: CreateOrderContext = {},
  ): Promise<CreateOrderResult> {
    return withSpan(SPAN_ORDER_CREATE, async (span) => {
      span.setAttribute('order.item_count', dto.items.length);
      const result = await this.createInner(dto, idempotencyKeyHeader, context);
      span.setAttributes({
        'order.id': result.order.id,
        'order.status': result.order.status,
        'order.idempotency.outcome': result.created ? 'created' : 'replay',
      });
      return result;
    });
  }

  private async createInner(
    dto: CreateOrderInput,
    idempotencyKeyHeader: string | undefined,
    context: CreateOrderContext,
  ): Promise<CreateOrderResult> {
    const started = Date.now();
    const idempotencyKey = this.requireIdempotencyKey(idempotencyKeyHeader);
    this.assertUniqueProductIds(dto);
    const requestHash = this.hashRequest(dto);
    const logFields = this.logFields(dto, context, started);

    this.logger.log(`Order creation started ${logFields}`);

    // Replay must succeed even if products later change price or become inactive.
    const existing = await withSpan(SPAN_ORDER_IDEMPOTENCY, () => this.findIdempotentOrder(dto.customerId, idempotencyKey));
    if (existing) return this.resolveExisting(existing, requestHash, dto, context, started);

    try {
      const created = await withSpan(SPAN_ORDER_PERSIST, () =>
        this.prisma.$transaction(async (tx) => this.createInTransaction(tx, dto, idempotencyKey, requestHash, context)),
      );
      this.metrics?.recordOrderCreated();
      this.metrics?.recordOrderTransition('NONE', created.status);
      this.logger.log(`Order created orderId=${created.id} ${this.logFields(dto, context, started)}`);
      return { created: true, order: created };
    } catch (error) {
      if (!this.isIdempotencyConflict(error)) {
        if (!(error instanceof BadRequestException) && !(error instanceof NotFoundException) && !(error instanceof ConflictException)) {
          this.logger.error(
            `Order transaction rollback customerId=${dto.customerId} itemCount=${dto.items.length} correlationId=${context.correlationId ?? '-'} durationMs=${Date.now() - started}`,
            error instanceof Error ? error.stack : undefined,
          );
        }
        throw error;
      }

      const raced = await this.findIdempotentOrder(dto.customerId, idempotencyKey);
      if (!raced) throw error;
      return this.resolveExisting(raced, requestHash, dto, context, started);
    }
  }

  async list(query: ListOrdersQueryDto): Promise<PaginatedResult<OrderListItemDto>> {
    const { skip, take, page, limit } = paginationArgs(query);
    const where = this.buildListWhere(query);

    const [rows, total] = await Promise.all([
      this.prisma.order.findMany({
        where,
        select: {
          id: true,
          status: true,
          totalAmount: true,
          createdAt: true,
          customer: { select: { id: true, firstName: true, lastName: true } },
          payment: { select: { status: true } },
          orderItems: { select: { productType: true } },
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip,
        take,
      }),
      this.prisma.order.count({ where }),
    ]);

    return paginated(
      rows.map((row) => ({
        id: row.id,
        customer: row.customer,
        status: row.status,
        paymentStatus: row.payment?.status ?? null,
        totalAmount: serializeMoney(row.totalAmount),
        itemCount: row.orderItems.length,
        productTypes: [...new Set(row.orderItems.map((item) => item.productType))],
        createdAt: row.createdAt.toISOString(),
      })),
      total,
      page,
      limit,
    );
  }

  async getById(id: string): Promise<OrderDetailResponseDto> {
    const order = await this.prisma.order.findUnique({
      where: { id },
      include: {
        customer: {
          select: { id: true, firstName: true, lastName: true, phone: true, createdAt: true, updatedAt: true },
        },
        payment: true,
        orderItems: {
          include: {
            product: { select: { id: true, name: true, type: true, status: true } },
            inventoryReservation: true,
            shipment: true,
            digitalEntitlement: true,
            subscriptionActivation: { include: { subscription: { select: { status: true } } } },
          },
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        },
        orderEvents: {
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        },
      },
    });
    if (!order) throw new NotFoundException('Order not found');

    return {
      id: order.id,
      customerId: order.customerId,
      status: order.status,
      totalAmount: serializeMoney(order.totalAmount),
      failureReason: order.failureReason,
      completedAt: order.completedAt?.toISOString() ?? null,
      createdAt: order.createdAt.toISOString(),
      updatedAt: order.updatedAt.toISOString(),
      customer: {
        id: order.customer.id,
        firstName: order.customer.firstName,
        lastName: order.customer.lastName,
        phone: order.customer.phone,
        createdAt: order.customer.createdAt.toISOString(),
        updatedAt: order.customer.updatedAt.toISOString(),
      },
      payment: order.payment
        ? {
          id: order.payment.id,
          orderId: order.payment.orderId,
          amount: serializeMoney(order.payment.amount),
          status: order.payment.status,
          reference: order.payment.reference,
          attempts: order.payment.attempts,
          reconciliationAttempts: order.payment.reconciliationAttempts,
          failureReason: order.payment.failureReason,
          paidAt: order.payment.paidAt?.toISOString() ?? null,
          nextRetryAt: order.payment.nextRetryAt?.toISOString() ?? null,
          createdAt: order.payment.createdAt.toISOString(),
          updatedAt: order.payment.updatedAt.toISOString(),
        }
        : null,
      items: order.orderItems.map((item) => ({
        id: item.id,
        productId: item.productId,
        productType: item.productType,
        quantity: item.quantity,
        unitPrice: serializeMoney(item.unitPrice),
        totalAmount: serializeMoney(item.totalAmount),
        subscriptionDurationDays: item.subscriptionDurationDays,
        status: item.status,
        attempts: item.attempts,
        maxAttempts: item.maxAttempts,
        nextRetryAt: item.nextRetryAt?.toISOString() ?? null,
        failureReason: item.failureReason,
        completedAt: item.completedAt?.toISOString() ?? null,
        createdAt: item.createdAt.toISOString(),
        product: item.product,
        inventoryReservation: item.inventoryReservation
          ? {
            id: item.inventoryReservation.id,
            inventoryId: item.inventoryReservation.inventoryId,
            quantity: item.inventoryReservation.quantity,
            status: item.inventoryReservation.status,
            reservedAt: item.inventoryReservation.reservedAt.toISOString(),
            confirmedAt: item.inventoryReservation.confirmedAt?.toISOString() ?? null,
            releasedAt: item.inventoryReservation.releasedAt?.toISOString() ?? null,
          }
          : null,
        shipment: item.shipment
          ? {
            id: item.shipment.id,
            trackingCode: item.shipment.trackingCode,
            status: item.shipment.status,
            failureReason: item.shipment.failureReason,
            shippedAt: item.shipment.shippedAt?.toISOString() ?? null,
            deliveredAt: item.shipment.deliveredAt?.toISOString() ?? null,
            createdAt: item.shipment.createdAt.toISOString(),
          }
          : null,
        digitalEntitlement: item.digitalEntitlement
          ? {
            id: item.digitalEntitlement.id,
            status: item.digitalEntitlement.status,
            grantedAt: item.digitalEntitlement.grantedAt.toISOString(),
            revokedAt: item.digitalEntitlement.revokedAt?.toISOString() ?? null,
          }
          : null,
        subscriptionActivation: item.subscriptionActivation
          ? {
            id: item.subscriptionActivation.id,
            subscriptionId: item.subscriptionActivation.subscriptionId,
            durationDays: item.subscriptionActivation.durationDays,
            previousExpiresAt: item.subscriptionActivation.previousExpiresAt?.toISOString() ?? null,
            newExpiresAt: item.subscriptionActivation.newExpiresAt.toISOString(),
            subscriptionStatus: item.subscriptionActivation.subscription.status,
            createdAt: item.subscriptionActivation.createdAt.toISOString(),
          }
          : null,
      })),
      events: order.orderEvents.map((event) => ({
        id: event.id,
        orderItemId: event.orderItemId,
        eventType: event.eventType,
        previousStatus: event.previousStatus,
        newStatus: event.newStatus,
        metadata: jsonObject(event.metadata),
        createdAt: event.createdAt.toISOString(),
      })),
    };
  }

  private async createInTransaction(
    tx: Prisma.TransactionClient,
    dto: CreateOrderInput,
    idempotencyKey: string,
    requestHash: string,
    context: CreateOrderContext,
  ): Promise<OrderCreatedResponseDto> {
    return withSpan(SPAN_ORDER_VALIDATE, async () => this.createValidated(tx, dto, idempotencyKey, requestHash, context));
  }

  private async createValidated(
    tx: Prisma.TransactionClient,
    dto: CreateOrderInput,
    idempotencyKey: string,
    requestHash: string,
    context: CreateOrderContext,
  ): Promise<OrderCreatedResponseDto> {
    const customer = await tx.customer.findUnique({ where: { id: dto.customerId } });
    if (!customer) throw new NotFoundException('Customer not found');

    const productIds = dto.items.map((item) => item.productId);
    const products = await tx.product.findMany({ where: { id: { in: productIds } } });
    if (products.length !== productIds.length) {
      throw new NotFoundException('One or more products were not found');
    }

    const productsById = new Map(products.map((product) => [product.id, product]));
    let totalAmount = 0n;
    const itemRows = dto.items.map((item) => {
      const product = productsById.get(item.productId);
      if (!product) throw new NotFoundException('One or more products were not found');
      if (product.status !== ProductStatus.ACTIVE) {
        throw new BadRequestException(`Product ${product.id} is not active`);
      }
      if (!SUPPORTED_PRODUCT_TYPES.has(product.type)) {
        throw new BadRequestException(`Product ${product.id} has an unsupported type`);
      }
      if (product.price < 0n) {
        throw new BadRequestException('Invalid monetary value');
      }
      if (
        product.type === ProductType.SUBSCRIPTION &&
        (product.subscriptionDurationDays === null || product.subscriptionDurationDays === undefined || product.subscriptionDurationDays < 1)
      ) {
        throw new BadRequestException(`Product ${product.id} is missing a purchased subscription duration`);
      }
      this.assertQuantity(product.type, item.quantity);
      const lineTotal = multiplyMoney(product.price, item.quantity);
      totalAmount = addMoney(totalAmount, lineTotal);
      return {
        productId: product.id,
        productType: product.type,
        quantity: item.quantity,
        unitPrice: product.price,
        totalAmount: lineTotal,
        subscriptionDurationDays: product.type === ProductType.SUBSCRIPTION ? product.subscriptionDurationDays : null,
        status: OrderItemStatus.PENDING,
        maxAttempts: this.config?.get<number>('fulfillment.maxAttempts') ?? 3,
      };
    });

    const order = await tx.order.create({
      data: {
        customerId: dto.customerId,
        status: OrderStatus.PENDING,
        totalAmount,
        idempotencyKey,
        requestHash,
        orderItems: { create: itemRows },
      },
    });

    const payment = await tx.payment.create({
      data: {
        orderId: order.id,
        amount: totalAmount,
        status: PaymentStatus.PENDING,
        attempts: 0,
        reference: `pay_${order.id}`,
      },
    });

    await tx.orderEvent.create({
      data: {
        orderId: order.id,
        eventType: OrderEventType.ORDER_CREATED,
        previousStatus: null,
        newStatus: OrderStatus.PENDING,
        metadata: { itemCount: itemRows.length, paymentId: payment.id },
      },
    });

    const eventId = randomUUID();
    await this.outbox.insert(
      {
        eventId,
        eventType: OUTBOX_EVENT_PAYMENT_REQUESTED,
        aggregateType: OUTBOX_AGGREGATE_PAYMENT,
        aggregateId: payment.id,
        payload: {
          eventId,
          orderId: order.id,
          paymentId: payment.id,
          paymentReference: payment.reference,
          customerId: order.customerId,
          amount: serializeMoney(totalAmount),
        },
      },
      tx,
    );
    this.logger.log(
      `Outbox event created orderId=${order.id} customerId=${order.customerId} itemCount=${itemRows.length} correlationId=${context.correlationId ?? '-'} eventType=${OUTBOX_EVENT_PAYMENT_REQUESTED}`,
    );

    return this.toCreatedResponse({ ...order, payment });
  }

  private toCreatedResponse(order: {
    id: string;
    customerId: string;
    status: OrderStatus;
    totalAmount: bigint;
    createdAt: Date;
    payment: { status: PaymentStatus } | null;
  }): OrderCreatedResponseDto {
    return {
      id: order.id,
      customerId: order.customerId,
      status: order.status,
      paymentStatus: order.payment?.status ?? PaymentStatus.PENDING,
      totalAmount: serializeMoney(order.totalAmount),
      createdAt: order.createdAt.toISOString(),
    };
  }

  private async findIdempotentOrder(customerId: string, idempotencyKey: string) {
    return this.prisma.order.findUnique({
      where: { customerId_idempotencyKey: { customerId, idempotencyKey } },
      include: { payment: true },
    });
  }

  private resolveExisting(
    existing: {
      id: string;
      customerId: string;
      status: OrderStatus;
      totalAmount: bigint;
      createdAt: Date;
      requestHash: string;
      payment: { status: PaymentStatus } | null;
    },
    requestHash: string,
    dto: CreateOrderInput,
    context: CreateOrderContext,
    started: number,
  ): CreateOrderResult {
    if (existing.requestHash !== requestHash) {
      this.metrics?.recordIdempotency('conflict');
      this.logger.warn(`Idempotency conflict orderId=${existing.id} ${this.logFields(dto, context, started)}`);
      throw new ConflictException('Idempotency-Key was already used with a different request');
    }

    this.metrics?.recordIdempotency('replay');
    this.logger.log(`Idempotent order replay orderId=${existing.id} ${this.logFields(dto, context, started)}`);
    return { created: false, order: this.toCreatedResponse(existing) };
  }

  private logFields(dto: CreateOrderInput, context: CreateOrderContext, started: number): string {
    return `customerId=${dto.customerId} itemCount=${dto.items.length} correlationId=${context.correlationId ?? '-'} durationMs=${Date.now() - started}`;
  }

  private requireIdempotencyKey(header: string | undefined): string {
    const key = header?.trim() ?? '';
    if (!key) throw new BadRequestException('Idempotency-Key header is required');
    if (key.length > IDEMPOTENCY_KEY_MAX) {
      throw new BadRequestException(`Idempotency-Key must be at most ${IDEMPOTENCY_KEY_MAX} characters`);
    }
    return key;
  }

  private assertUniqueProductIds(dto: CreateOrderInput): void {
    const ids = dto.items.map((item) => item.productId);
    if (new Set(ids).size !== ids.length) {
      throw new BadRequestException('Duplicate product IDs are not allowed in the same order');
    }
  }

  private assertQuantity(type: ProductType, quantity: number): void {
    if ((type === ProductType.DIGITAL || type === ProductType.SUBSCRIPTION) && quantity !== 1) {
      throw new BadRequestException(`${type} items must have quantity 1`);
    }
  }

  private hashRequest(dto: CreateOrderInput): string {
    const canonical = {
      customerId: dto.customerId,
      items: [...dto.items]
        .map((item) => ({ productId: item.productId, quantity: item.quantity }))
        .toSorted((left, right) => left.productId.localeCompare(right.productId)),
    };
    return createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
  }

  private isIdempotencyConflict(error: unknown): boolean {
    if (!isPrismaUniqueViolation(error)) return false;
    return (
      uniqueConstraintMatches(error, ['customer_id', 'idempotency_key']) ||
      uniqueConstraintMatches(error, ['customerid', 'idempotencykey']) ||
      uniqueConstraintMatches(error, ['orders_customer_id_idempotency_key_key'])
    );
  }

  private buildListWhere(query: ListOrdersQueryDto): Prisma.OrderWhereInput {
    const search = query.search?.trim();
    const createdAt: Prisma.DateTimeFilter = {};
    if (query.from) createdAt.gte = this.startOfDay(query.from);
    if (query.to) createdAt.lte = this.endOfDay(query.to);

    return {
      ...(query.customerId ? { customerId: query.customerId } : {}),
      ...(query.status ? { status: query.status } : {}),
      ...(query.paymentStatus ? { payment: { status: query.paymentStatus } } : {}),
      ...(query.productType ? { orderItems: { some: { productType: query.productType } } } : {}),
      ...(query.from || query.to ? { createdAt } : {}),
      ...(search
        ? UUID_PATTERN.test(search)
          ? { OR: [{ id: search }, { customerId: search }] }
          : {
              customer: {
                OR: [
                  { firstName: { contains: search, mode: 'insensitive' } },
                  { lastName: { contains: search, mode: 'insensitive' } },
                ],
              },
            }
        : {}),
    };
  }

  private startOfDay(value: string): Date {
    return value.length === 10 ? new Date(`${value}T00:00:00.000Z`) : new Date(value);
  }

  private endOfDay(value: string): Date {
    return value.length === 10 ? new Date(`${value}T23:59:59.999Z`) : new Date(value);
  }
}
