import { Injectable, NotFoundException } from '@nestjs/common';
import {
  EntitlementStatus,
  PaymentStatus,
  Prisma,
  ProductType,
} from '../../database/generated/client.js';
import { PrismaService } from '../../database/prisma.service.js';
import { customerDisplayName } from '../../common/normalize.js';
import { paginated, paginationArgs, type PaginatedResult } from '../../common/pagination.js';
import type { ListDigitalEntitlementsQueryDto } from './dto/list-digital-entitlements-query.dto.js';
import type {
  DigitalEntitlementDetailDto,
  DigitalEntitlementListItemDto,
} from './dto/digital-entitlement-response.dto.js';

export class PermanentDigitalFulfillmentError extends Error {
  readonly permanent = true;

  constructor(
    message: string,
    readonly errorCode: string,
  ) {
    super(message);
    this.name = 'PermanentDigitalFulfillmentError';
  }
}

export type CreatedDigitalEntitlement = {
  id: string;
  customerId: string;
  productId: string;
  orderItemId: string;
  status: EntitlementStatus;
};

@Injectable()
export class DigitalService {
  constructor(private readonly prisma: PrismaService) {}

  async list(query: ListDigitalEntitlementsQueryDto): Promise<PaginatedResult<DigitalEntitlementListItemDto>> {
    const { skip, take, page, limit } = paginationArgs(query);
    const where: Prisma.DigitalEntitlementWhereInput = {
      ...(query.customerId ? { customerId: query.customerId } : {}),
      ...(query.productId ? { productId: query.productId } : {}),
      ...(query.orderItemId ? { orderItemId: query.orderItemId } : {}),
      ...(query.status ? { status: query.status } : {}),
    };
    const [rows, total] = await Promise.all([
      this.prisma.digitalEntitlement.findMany({
        where,
        include: {
          product: { select: { id: true, name: true } },
          orderItem: { select: { orderId: true } },
        },
        orderBy: [{ grantedAt: 'desc' }, { id: 'desc' }],
        skip,
        take,
      }),
      this.prisma.digitalEntitlement.count({ where }),
    ]);
    const customers = await this.loadCustomers(rows.map((row) => row.customerId));
    return paginated(
      rows.map((row) => this.toListItem(row, customers.get(row.customerId)?.name ?? '')),
      total,
      page,
      limit,
    );
  }

  async getById(id: string): Promise<DigitalEntitlementDetailDto> {
    const row = await this.prisma.digitalEntitlement.findUnique({
      where: { id },
      include: {
        product: { select: { id: true, name: true, type: true } },
        orderItem: { select: { orderId: true } },
      },
    });
    if (!row) throw new NotFoundException('Digital entitlement not found');
    const customer = await this.prisma.customer.findUnique({
      where: { id: row.customerId },
      select: { id: true, firstName: true, lastName: true },
    });
    if (!customer) throw new NotFoundException('Digital entitlement not found');
    const listItem = this.toListItem(row, customerDisplayName(customer.firstName, customer.lastName));
    return {
      id: listItem.id,
      customerId: listItem.customerId,
      customerName: listItem.customerName,
      productId: listItem.productId,
      productName: listItem.productName,
      orderId: listItem.orderId,
      orderItemId: listItem.orderItemId,
      status: listItem.status,
      grantedAt: listItem.grantedAt,
      revokedAt: listItem.revokedAt,
      createdAt: listItem.createdAt,
      updatedAt: listItem.updatedAt,
      customer,
      product: row.product,
    };
  }

  /**
   * Creates or verifies the unique entitlement for a digital order item.
   * Customer and product identities are loaded from PostgreSQL.
   */
  async createEntitlement(
    tx: Prisma.TransactionClient,
    input: { orderId: string; orderItemId: string },
  ): Promise<CreatedDigitalEntitlement> {
    const item = await tx.orderItem.findUnique({
      where: { id: input.orderItemId },
      select: {
        id: true,
        orderId: true,
        productId: true,
        productType: true,
        quantity: true,
      },
    });
    if (!item || item.orderId !== input.orderId) {
      throw new PermanentDigitalFulfillmentError('Order item does not belong to the order', 'INVALID_RELATIONSHIP');
    }
    if (item.productType !== ProductType.DIGITAL) {
      throw new PermanentDigitalFulfillmentError('Order item is not DIGITAL', 'INVALID_PRODUCT_TYPE');
    }
    if (item.quantity !== 1) {
      throw new PermanentDigitalFulfillmentError('DIGITAL items must have quantity 1', 'INVALID_QUANTITY');
    }

    const order = await tx.order.findUnique({
      where: { id: input.orderId },
      select: { id: true, customerId: true, payment: { select: { status: true } } },
    });
    if (!order) {
      throw new PermanentDigitalFulfillmentError('Order was not found', 'INVALID_RELATIONSHIP');
    }
    if (order.payment?.status !== PaymentStatus.SUCCEEDED) {
      throw new PermanentDigitalFulfillmentError('Order payment is not successful', 'PAYMENT_NOT_SUCCESSFUL');
    }

    const existing = await tx.digitalEntitlement.findUnique({ where: { orderItemId: item.id } });
    if (existing) {
      this.assertMatchingIdentity(existing, order.customerId, item.productId, item.id);
      return existing;
    }

    const created = await tx.digitalEntitlement.create({
      data: {
        customerId: order.customerId,
        productId: item.productId,
        orderItemId: item.id,
        status: EntitlementStatus.ACTIVE,
        grantedAt: new Date(),
        revokedAt: null,
      },
    });
    return created;
  }

  async assertCompletedEntitlement(orderItemId: string, customerId: string, productId: string): Promise<CreatedDigitalEntitlement> {
    const existing = await this.prisma.digitalEntitlement.findUnique({ where: { orderItemId } });
    if (!existing) {
      throw new PermanentDigitalFulfillmentError(
        'Completed digital item is missing its entitlement',
        'INCONSISTENT_ENTITLEMENT',
      );
    }
    this.assertMatchingIdentity(existing, customerId, productId, orderItemId);
    return existing;
  }

  private assertMatchingIdentity(
    entitlement: { customerId: string; productId: string; orderItemId: string },
    customerId: string,
    productId: string,
    orderItemId: string,
  ): void {
    if (
      entitlement.customerId !== customerId ||
      entitlement.productId !== productId ||
      entitlement.orderItemId !== orderItemId
    ) {
      throw new PermanentDigitalFulfillmentError(
        'Existing digital entitlement does not match the purchased item',
        'INCONSISTENT_ENTITLEMENT',
      );
    }
  }

  private async loadCustomers(ids: string[]) {
    const unique = [...new Set(ids)];
    if (unique.length === 0) return new Map<string, { name: string }>();
    const customers = await this.prisma.customer.findMany({
      where: { id: { in: unique } },
      select: { id: true, firstName: true, lastName: true },
    });
    return new Map(
      customers.map((customer) => [customer.id, { name: customerDisplayName(customer.firstName, customer.lastName) }]),
    );
  }

  private toListItem(
    row: {
      id: string;
      customerId: string;
      productId: string;
      orderItemId: string;
      status: EntitlementStatus;
      grantedAt: Date;
      revokedAt: Date | null;
      createdAt: Date;
      updatedAt: Date;
      product: { name: string };
      orderItem: { orderId: string };
    },
    customerName: string,
  ): DigitalEntitlementListItemDto {
    return {
      id: row.id,
      customerId: row.customerId,
      customerName,
      productId: row.productId,
      productName: row.product.name,
      orderId: row.orderItem.orderId,
      orderItemId: row.orderItemId,
      status: row.status,
      grantedAt: row.grantedAt.toISOString(),
      revokedAt: row.revokedAt?.toISOString() ?? null,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }
}
