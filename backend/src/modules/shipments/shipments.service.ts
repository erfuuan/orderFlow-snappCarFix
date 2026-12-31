import { Injectable, NotFoundException } from '@nestjs/common';
import { Prisma, ShipmentStatus, type Shipment } from '../../database/generated/client.js';
import { PrismaService } from '../../database/prisma.service.js';
import { paginated, paginationArgs, type PaginatedResult } from '../../common/pagination.js';
import type { ListShipmentsQueryDto } from './dto/list-shipments-query.dto.js';
import type { ShipmentDetailDto, ShipmentListItemDto } from './dto/shipment-response.dto.js';

export class PermanentShipmentError extends Error {
  readonly permanent = true;

  constructor(
    message: string,
    readonly errorCode: string,
  ) {
    super(message);
    this.name = 'PermanentShipmentError';
  }
}

type ShipmentRow = {
  id: string;
  order_item_id: string;
  tracking_code: string | null;
  status: ShipmentStatus;
  failure_reason: string | null;
  shipped_at: Date | null;
  delivered_at: Date | null;
  created_at: Date;
  updated_at: Date;
};

export type LockedShipment = ShipmentRow;

export function trackingCodeForOrderItem(orderItemId: string): string {
  return `OF-${orderItemId.replaceAll('-', '').toUpperCase()}`;
}

@Injectable()
export class ShipmentsService {
  constructor(private readonly prisma: PrismaService) {}

  async list(query: ListShipmentsQueryDto): Promise<PaginatedResult<ShipmentListItemDto>> {
    const { skip, take, page, limit } = paginationArgs(query);
    const where: Prisma.ShipmentWhereInput = {
      ...(query.orderItemId ? { orderItemId: query.orderItemId } : {}),
      ...(query.status ? { status: query.status } : {}),
      ...(query.trackingCode ? { trackingCode: query.trackingCode } : {}),
      ...(query.orderId ? { orderItem: { orderId: query.orderId } } : {}),
    };
    const [rows, total] = await Promise.all([
      this.prisma.shipment.findMany({
        where,
        include: {
          orderItem: {
            select: {
              orderId: true,
              productId: true,
              product: { select: { name: true } },
            },
          },
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip,
        take,
      }),
      this.prisma.shipment.count({ where }),
    ]);
    return paginated(
      rows.map((row) => this.toListItem(row)),
      total,
      page,
      limit,
    );
  }

  async getById(id: string): Promise<ShipmentDetailDto> {
    const row = await this.prisma.shipment.findUnique({
      where: { id },
      include: {
        orderItem: {
          select: {
            orderId: true,
            productId: true,
            product: { select: { id: true, name: true, type: true } },
          },
        },
      },
    });
    if (!row) throw new NotFoundException('Shipment not found');
    const listItem = this.toListItem(row);
    return {
      id: listItem.id,
      orderId: listItem.orderId,
      orderItemId: listItem.orderItemId,
      productId: listItem.productId,
      productName: listItem.productName,
      trackingCode: listItem.trackingCode,
      status: listItem.status,
      failureReason: listItem.failureReason,
      shippedAt: listItem.shippedAt,
      deliveredAt: listItem.deliveredAt,
      createdAt: listItem.createdAt,
      updatedAt: listItem.updatedAt,
      product: row.orderItem.product,
    };
  }

  async lockByOrderItemId(tx: Prisma.TransactionClient, orderItemId: string): Promise<LockedShipment | null> {
    const rows = await tx.$queryRaw<LockedShipment[]>`
      SELECT
        id, order_item_id, tracking_code, status, failure_reason,
        shipped_at, delivered_at, created_at, updated_at
      FROM shipments
      WHERE order_item_id = ${orderItemId}::uuid
      FOR UPDATE
    `;
    return rows[0] ?? null;
  }

  async createForOrderItem(
    tx: Prisma.TransactionClient,
    orderItemId: string,
  ): Promise<{ shipment: LockedShipment; created: boolean }> {
    const existing = await this.lockByOrderItemId(tx, orderItemId);
    if (existing) {
      this.assertMatchingShipment(existing, orderItemId);
      return { shipment: existing, created: false };
    }

    const trackingCode = trackingCodeForOrderItem(orderItemId);
    const inserted = await tx.$queryRaw<LockedShipment[]>`
      INSERT INTO shipments (
        id, order_item_id, tracking_code, status, created_at, updated_at
      )
      VALUES (
        gen_random_uuid(),
        ${orderItemId}::uuid,
        ${trackingCode},
        'CREATED'::shipment_status,
        NOW(),
        NOW()
      )
      ON CONFLICT (order_item_id) DO NOTHING
      RETURNING
        id, order_item_id, tracking_code, status, failure_reason,
        shipped_at, delivered_at, created_at, updated_at
    `;
    if (inserted[0]) return { shipment: inserted[0], created: true };

    const raced = await this.lockByOrderItemId(tx, orderItemId);
    if (!raced) {
      throw new PermanentShipmentError('Shipment row disappeared after a conflicting insert', 'INCONSISTENT_SHIPMENT');
    }
    this.assertMatchingShipment(raced, orderItemId);
    return { shipment: raced, created: false };
  }

  assertMatchingShipment(shipment: LockedShipment | Shipment, orderItemId: string): void {
    const shipmentOrderItemId = 'order_item_id' in shipment ? shipment.order_item_id : shipment.orderItemId;
    const trackingCode = 'tracking_code' in shipment ? shipment.tracking_code : shipment.trackingCode;
    const status = shipment.status;
    if (shipmentOrderItemId !== orderItemId) {
      throw new PermanentShipmentError('Existing shipment does not belong to the order item', 'INCONSISTENT_SHIPMENT');
    }
    if (trackingCode !== trackingCodeForOrderItem(orderItemId)) {
      throw new PermanentShipmentError('Existing shipment tracking code is inconsistent', 'INCONSISTENT_SHIPMENT');
    }
    if (status === ShipmentStatus.FAILED || status === ShipmentStatus.CANCELLED || status === ShipmentStatus.PENDING) {
      throw new PermanentShipmentError(`Existing shipment status is ${status}`, 'INCONSISTENT_SHIPMENT');
    }
  }

  private toListItem(row: {
    id: string;
    orderItemId: string;
    trackingCode: string | null;
    status: ShipmentStatus;
    failureReason: string | null;
    shippedAt: Date | null;
    deliveredAt: Date | null;
    createdAt: Date;
    updatedAt: Date;
    orderItem: { orderId: string; productId: string; product: { name: string } };
  }): ShipmentListItemDto {
    return {
      id: row.id,
      orderId: row.orderItem.orderId,
      orderItemId: row.orderItemId,
      productId: row.orderItem.productId,
      productName: row.orderItem.product.name,
      trackingCode: row.trackingCode,
      status: row.status,
      failureReason: row.failureReason,
      shippedAt: row.shippedAt?.toISOString() ?? null,
      deliveredAt: row.deliveredAt?.toISOString() ?? null,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }
}
