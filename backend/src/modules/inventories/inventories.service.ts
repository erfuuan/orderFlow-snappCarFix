import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import {
  OrderEventType,
  Prisma,
  ReservationStatus,
  type Inventory,
  type InventoryReservation,
} from '../../database/generated/client.js';
import { PrismaService } from '../../database/prisma.service.js';
import { paginated, paginationArgs, type PaginatedResult } from '../../common/pagination.js';
import { OrderEventsService } from '../order-events/order-events.service.js';
import type { ListInventoriesQueryDto } from './dto/list-inventories-query.dto.js';
import { INVENTORY_QUANTITY_MAX } from './dto/restock-inventory.dto.js';
import type {
  InventoryDetailDto,
  InventoryListItemDto,
  InventoryReservationDto,
} from './dto/inventory-response.dto.js';

export class PermanentInventoryError extends Error {
  readonly permanent = true;

  constructor(
    message: string,
    readonly errorCode: string,
  ) {
    super(message);
    this.name = 'PermanentInventoryError';
  }
}

export class InsufficientInventoryError extends PermanentInventoryError {
  constructor() {
    super('INSUFFICIENT_INVENTORY', 'INSUFFICIENT_INVENTORY');
    this.name = 'InsufficientInventoryError';
  }
}

type InventoryRow = {
  id: string;
  product_id: string;
  available_quantity: number;
  reserved_quantity: number;
};

type ReservationRow = {
  id: string;
  inventory_id: string;
  order_item_id: string;
  quantity: number;
  status: ReservationStatus;
  reserved_at: Date;
  confirmed_at: Date | null;
  released_at: Date | null;
};

export type LockedInventory = InventoryRow;
export type LockedReservation = ReservationRow;

@Injectable()
export class InventoriesService {
  private readonly logger = new Logger(InventoriesService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly orderEvents: OrderEventsService,
  ) {}

  async list(query: ListInventoriesQueryDto): Promise<PaginatedResult<InventoryListItemDto>> {
    const { skip, take, page, limit } = paginationArgs(query);
    const search = query.search?.trim();
    const where: Prisma.InventoryWhereInput = {
      ...(query.productId ? { productId: query.productId } : {}),
      ...(search ? { product: { name: { contains: search, mode: 'insensitive' } } } : {}),
    };
    const [rows, total] = await Promise.all([
      this.prisma.inventory.findMany({
        where,
        include: { product: { select: { name: true } } },
        orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
        skip,
        take,
      }),
      this.prisma.inventory.count({ where }),
    ]);
    return paginated(
      rows.map((row) => this.toListItem(row)),
      total,
      page,
      limit,
    );
  }

  async getById(id: string): Promise<InventoryDetailDto> {
    const row = await this.prisma.inventory.findUnique({
      where: { id },
      include: {
        product: { select: { id: true, name: true, type: true } },
        reservations: { orderBy: [{ reservedAt: 'desc' }, { id: 'desc' }], take: 50 },
      },
    });
    if (!row) throw new NotFoundException('Inventory not found');
    const listItem = this.toListItem(row);
    return {
      id: listItem.id,
      productId: listItem.productId,
      productName: listItem.productName,
      availableQuantity: listItem.availableQuantity,
      reservedQuantity: listItem.reservedQuantity,
      createdAt: listItem.createdAt,
      updatedAt: listItem.updatedAt,
      product: row.product,
      reservations: row.reservations.map((reservation) => this.toReservation(reservation)),
    };
  }

  async restock(id: string, quantity: number): Promise<InventoryDetailDto> {
    this.assertPositiveQuantity(quantity);
    const updated = await this.prisma.$queryRaw<InventoryRow[]>`
      UPDATE inventories
      SET
        available_quantity = available_quantity + ${quantity},
        updated_at = NOW()
      WHERE id = ${id}::uuid
        AND available_quantity <= ${INVENTORY_QUANTITY_MAX - quantity}
      RETURNING id, product_id, available_quantity, reserved_quantity
    `;
    if (!updated[0]) {
      const existing = await this.prisma.inventory.findUnique({ where: { id }, select: { id: true } });
      if (!existing) throw new NotFoundException('Inventory not found');
      throw new BadRequestException('Restock would overflow available quantity');
    }
    this.logger.log({
      msg: 'Inventory restocked',
      context: InventoriesService.name,
      inventoryId: id,
      quantity,
      availableQuantity: updated[0].available_quantity,
      reservedQuantity: updated[0].reserved_quantity,
    });
    return this.getById(id);
  }

  async lockByProductId(tx: Prisma.TransactionClient, productId: string): Promise<LockedInventory | null> {
    const rows = await tx.$queryRaw<LockedInventory[]>`
      SELECT id, product_id, available_quantity, reserved_quantity
      FROM inventories
      WHERE product_id = ${productId}::uuid
      FOR UPDATE
    `;
    return rows[0] ?? null;
  }

  async lockReservation(tx: Prisma.TransactionClient, orderItemId: string): Promise<LockedReservation | null> {
    const rows = await tx.$queryRaw<LockedReservation[]>`
      SELECT id, inventory_id, order_item_id, quantity, status, reserved_at, confirmed_at, released_at
      FROM inventory_reservations
      WHERE order_item_id = ${orderItemId}::uuid
      FOR UPDATE
    `;
    return rows[0] ?? null;
  }

  async reserveAtomically(
    tx: Prisma.TransactionClient,
    productId: string,
    quantity: number,
  ): Promise<LockedInventory> {
    this.assertPositiveQuantity(quantity);
    const reserved = await tx.$queryRaw<LockedInventory[]>`
      UPDATE inventories
      SET
        available_quantity = available_quantity - ${quantity},
        reserved_quantity = reserved_quantity + ${quantity},
        updated_at = NOW()
      WHERE product_id = ${productId}::uuid
        AND available_quantity >= ${quantity}
      RETURNING id, product_id, available_quantity, reserved_quantity
    `;
    if (reserved[0]) return reserved[0];
    const existing = await this.lockByProductId(tx, productId);
    if (!existing) {
      throw new PermanentInventoryError('Inventory row was not found for the purchased product', 'INVENTORY_NOT_FOUND');
    }
    throw new InsufficientInventoryError();
  }

  async createReservation(
    tx: Prisma.TransactionClient,
    input: { inventoryId: string; orderItemId: string; quantity: number },
  ): Promise<LockedReservation> {
    this.assertPositiveQuantity(input.quantity);
    const created = await tx.$queryRaw<LockedReservation[]>`
      INSERT INTO inventory_reservations (
        id, inventory_id, order_item_id, quantity, status, reserved_at, created_at, updated_at
      )
      VALUES (
        gen_random_uuid(),
        ${input.inventoryId}::uuid,
        ${input.orderItemId}::uuid,
        ${input.quantity},
        'RESERVED'::reservation_status,
        NOW(),
        NOW(),
        NOW()
      )
      RETURNING id, inventory_id, order_item_id, quantity, status, reserved_at, confirmed_at, released_at
    `;
    if (!created[0]) throw new PermanentInventoryError('Inventory reservation insert returned no row', 'INCONSISTENT_RESERVATION');
    return created[0];
  }

  async reuseReleasedReservation(
    tx: Prisma.TransactionClient,
    input: { reservationId: string; inventoryId: string; quantity: number },
  ): Promise<LockedReservation> {
    const updated = await tx.$queryRaw<LockedReservation[]>`
      UPDATE inventory_reservations
      SET
        inventory_id = ${input.inventoryId}::uuid,
        quantity = ${input.quantity},
        status = 'RESERVED'::reservation_status,
        reserved_at = NOW(),
        confirmed_at = NULL,
        released_at = NULL,
        updated_at = NOW()
      WHERE id = ${input.reservationId}::uuid
        AND status = 'RELEASED'::reservation_status
      RETURNING id, inventory_id, order_item_id, quantity, status, reserved_at, confirmed_at, released_at
    `;
    if (!updated[0]) {
      throw new PermanentInventoryError('Released reservation could not be reused', 'INCONSISTENT_RESERVATION');
    }
    return updated[0];
  }

  async confirmReservation(
    tx: Prisma.TransactionClient,
    reservation: LockedReservation,
  ): Promise<LockedReservation> {
    if (reservation.status === ReservationStatus.CONFIRMED) return reservation;
    if (reservation.status !== ReservationStatus.RESERVED) {
      throw new PermanentInventoryError('Only a RESERVED reservation can be confirmed', 'INCONSISTENT_RESERVATION');
    }
    const confirmed = await tx.$queryRaw<LockedReservation[]>`
      UPDATE inventory_reservations
      SET
        status = 'CONFIRMED'::reservation_status,
        confirmed_at = NOW(),
        updated_at = NOW()
      WHERE id = ${reservation.id}::uuid
        AND status = 'RESERVED'::reservation_status
      RETURNING id, inventory_id, order_item_id, quantity, status, reserved_at, confirmed_at, released_at
    `;
    if (!confirmed[0]) {
      throw new PermanentInventoryError('Reservation confirmation did not update one row', 'INCONSISTENT_RESERVATION');
    }
    const inventory = await tx.$queryRaw<LockedInventory[]>`
      UPDATE inventories
      SET
        reserved_quantity = reserved_quantity - ${reservation.quantity},
        updated_at = NOW()
      WHERE id = ${reservation.inventory_id}::uuid
        AND reserved_quantity >= ${reservation.quantity}
      RETURNING id, product_id, available_quantity, reserved_quantity
    `;
    if (!inventory[0]) {
      throw new PermanentInventoryError('Inventory confirmation update did not affect one row', 'INCONSISTENT_INVENTORY');
    }
    return confirmed[0];
  }

  async releaseReservation(
    tx: Prisma.TransactionClient,
    input: { orderId: string; orderItemId: string; correlationId: string },
  ): Promise<LockedReservation | null> {
    const reservation = await this.lockReservation(tx, input.orderItemId);
    if (!reservation) return null;
    if (reservation.status === ReservationStatus.RELEASED) return reservation;
    if (reservation.status === ReservationStatus.CONFIRMED) {
      throw new PermanentInventoryError('Confirmed reservations cannot be released', 'INCONSISTENT_RESERVATION');
    }
    const released = await tx.$queryRaw<LockedReservation[]>`
      UPDATE inventory_reservations
      SET
        status = 'RELEASED'::reservation_status,
        released_at = NOW(),
        updated_at = NOW()
      WHERE id = ${reservation.id}::uuid
        AND status = 'RESERVED'::reservation_status
      RETURNING id, inventory_id, order_item_id, quantity, status, reserved_at, confirmed_at, released_at
    `;
    if (!released[0]) {
      throw new PermanentInventoryError('Reservation release did not update one row', 'INCONSISTENT_RESERVATION');
    }
    const inventory = await tx.$queryRaw<LockedInventory[]>`
      UPDATE inventories
      SET
        available_quantity = available_quantity + ${reservation.quantity},
        reserved_quantity = reserved_quantity - ${reservation.quantity},
        updated_at = NOW()
      WHERE id = ${reservation.inventory_id}::uuid
        AND reserved_quantity >= ${reservation.quantity}
      RETURNING id, product_id, available_quantity, reserved_quantity
    `;
    if (!inventory[0]) {
      throw new PermanentInventoryError('Inventory release update did not affect one row', 'INCONSISTENT_INVENTORY');
    }
    await this.orderEvents.append(
      {
        orderId: input.orderId,
        orderItemId: input.orderItemId,
        eventType: OrderEventType.INVENTORY_RELEASED,
        previousStatus: ReservationStatus.RESERVED,
        newStatus: ReservationStatus.RELEASED,
        metadata: {
          reservationId: reservation.id,
          inventoryId: reservation.inventory_id,
          quantity: reservation.quantity,
          correlationId: input.correlationId,
        },
      },
      tx,
    );
    return released[0];
  }

  assertMatchingReservation(
    reservation: LockedReservation,
    expected: { inventoryId: string; orderItemId: string; quantity: number },
  ): void {
    if (
      reservation.inventory_id !== expected.inventoryId ||
      reservation.order_item_id !== expected.orderItemId ||
      reservation.quantity !== expected.quantity
    ) {
      throw new PermanentInventoryError(
        'Existing inventory reservation does not match the purchased item',
        'INCONSISTENT_RESERVATION',
      );
    }
  }

  private assertPositiveQuantity(quantity: number): void {
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > INVENTORY_QUANTITY_MAX) {
      throw new PermanentInventoryError('Inventory quantity must be a positive integer', 'INVALID_QUANTITY');
    }
  }

  private toListItem(row: Inventory & { product: { name: string } }): InventoryListItemDto {
    return {
      id: row.id,
      productId: row.productId,
      productName: row.product.name,
      availableQuantity: row.availableQuantity,
      reservedQuantity: row.reservedQuantity,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  private toReservation(row: InventoryReservation): InventoryReservationDto {
    return {
      id: row.id,
      inventoryId: row.inventoryId,
      orderItemId: row.orderItemId,
      quantity: row.quantity,
      status: row.status,
      reservedAt: row.reservedAt.toISOString(),
      confirmedAt: row.confirmedAt?.toISOString() ?? null,
      releasedAt: row.releasedAt?.toISOString() ?? null,
    };
  }
}
