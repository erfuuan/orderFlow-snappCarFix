import { Injectable, Logger } from '@nestjs/common';
import {
  OrderEventType,
  PaymentStatus,
  Prisma,
  ProductType,
  ReservationStatus,
} from '../../database/generated/client.js';
import { PrismaService } from '../../database/prisma.service.js';
import { OrderEventsService } from '../order-events/order-events.service.js';
import { FulfillmentService, OwnershipLostError } from '../fulfillment/fulfillment.service.js';
import {
  InventoriesService,
  PermanentInventoryError,
  type LockedReservation,
} from '../inventories/inventories.service.js';
import {
  PermanentShipmentError,
  ShipmentsService,
  type LockedShipment,
} from '../shipments/shipments.service.js';
import { physicalFulfillmentTestHooks } from './physical.constants.js';
import {
  SPAN_INVENTORY_CONFIRM,
  SPAN_INVENTORY_RESERVE,
  SPAN_SHIPMENT_CREATE,
} from '../../infrastructure/observe/tracing/tracing.constants.js';
import { withSpan } from '../../infrastructure/observe/tracing/tracing.service.js';

export class PermanentPhysicalFulfillmentError extends Error {
  readonly permanent = true;

  constructor(
    message: string,
    readonly errorCode: string,
  ) {
    super(message);
    this.name = 'PermanentPhysicalFulfillmentError';
  }
}

export type PhysicalFulfillmentResult = {
  inventoryId: string;
  reservationId: string;
  shipmentId: string;
  trackingCode: string | null;
  productId: string;
  quantity: number;
  reserved: boolean;
  shipmentCreated: boolean;
};

@Injectable()
export class PhysicalService {
  private readonly logger = new Logger(PhysicalService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly fulfillment: FulfillmentService,
    private readonly inventories: InventoriesService,
    private readonly shipments: ShipmentsService,
    private readonly orderEvents: OrderEventsService,
  ) {}

  async fulfill(
    tx: Prisma.TransactionClient,
    input: { orderId: string; orderItemId: string; processingToken: string; correlationId: string },
  ): Promise<PhysicalFulfillmentResult> {
    const locked = await this.fulfillment.lockOrderPaymentAndItem(tx, input.orderId, input.orderItemId);
    if (!locked) {
      throw new PermanentPhysicalFulfillmentError('Order item does not belong to the order', 'INVALID_RELATIONSHIP');
    }
    if (locked.payment.status !== PaymentStatus.SUCCEEDED) {
      throw new PermanentPhysicalFulfillmentError('Order payment is not successful', 'PAYMENT_NOT_SUCCESSFUL');
    }
    if (!locked.leaseValid || locked.item.processingToken !== input.processingToken) {
      throw new OwnershipLostError();
    }
    if (locked.item.productType !== ProductType.PHYSICAL) {
      throw new PermanentPhysicalFulfillmentError('Order item is not PHYSICAL', 'INVALID_PRODUCT_TYPE');
    }
    if (locked.item.quantity < 1) {
      throw new PermanentPhysicalFulfillmentError('Physical quantity must be positive', 'INVALID_QUANTITY');
    }

    const inventory = await this.inventories.lockByProductId(tx, locked.item.productId);
    if (!inventory) {
      throw new PermanentInventoryError('Inventory row was not found for the purchased product', 'INVENTORY_NOT_FOUND');
    }

    let reservation = await this.inventories.lockReservation(tx, locked.item.id);
    let reserved = false;
    ({ reservation, reserved } = await withSpan(SPAN_INVENTORY_RESERVE, async (span) => {
      span.setAttributes({
        'order.id': input.orderId,
        'order.item.id': input.orderItemId,
        'product.type': ProductType.PHYSICAL,
      });
      if (reservation) {
        this.inventories.assertMatchingReservation(reservation, {
          inventoryId: inventory.id,
          orderItemId: locked.item.id,
          quantity: locked.item.quantity,
        });
        if (reservation.status === ReservationStatus.RELEASED) {
          await this.inventories.reserveAtomically(tx, locked.item.productId, locked.item.quantity);
          await physicalFulfillmentTestHooks.afterInventoryDecrement?.();
          return {
            reservation: await this.inventories.reuseReleasedReservation(tx, {
              reservationId: reservation.id,
              inventoryId: inventory.id,
              quantity: locked.item.quantity,
            }),
            reserved: true,
          };
        }
        return { reservation, reserved };
      }
      await this.inventories.reserveAtomically(tx, locked.item.productId, locked.item.quantity);
      await physicalFulfillmentTestHooks.afterInventoryDecrement?.();
      return {
        reservation: await this.inventories.createReservation(tx, {
          inventoryId: inventory.id,
          orderItemId: locked.item.id,
          quantity: locked.item.quantity,
        }),
        reserved: true,
      };
    }));
    if (reserved) {
      await physicalFulfillmentTestHooks.afterReservationCreate?.();
      await this.orderEvents.append(
        {
          orderId: input.orderId,
          orderItemId: locked.item.id,
          eventType: OrderEventType.INVENTORY_RESERVED,
          previousStatus: null,
          newStatus: ReservationStatus.RESERVED,
          metadata: {
            reservationId: reservation.id,
            inventoryId: inventory.id,
            productId: locked.item.productId,
            quantity: locked.item.quantity,
            correlationId: input.correlationId,
          },
        },
        tx,
      );
      this.logger.log({
        msg: 'Inventory reserved',
        context: PhysicalService.name,
        orderId: input.orderId,
        orderItemId: locked.item.id,
        productId: locked.item.productId,
        inventoryId: inventory.id,
        reservationId: reservation.id,
        quantity: locked.item.quantity,
      });
    }

    const shipmentResult = await withSpan(SPAN_SHIPMENT_CREATE, () => this.shipments.createForOrderItem(tx, locked.item.id));
    await physicalFulfillmentTestHooks.afterShipmentCreate?.();
    if (shipmentResult.created) {
      await this.orderEvents.append(
        {
          orderId: input.orderId,
          orderItemId: locked.item.id,
          eventType: OrderEventType.SHIPMENT_CREATED,
          previousStatus: null,
          newStatus: shipmentResult.shipment.status,
          metadata: {
            shipmentId: shipmentResult.shipment.id,
            trackingCode: shipmentResult.shipment.tracking_code,
            correlationId: input.correlationId,
          },
        },
        tx,
      );
      this.logger.log({
        msg: 'Shipment created',
        context: PhysicalService.name,
        orderId: input.orderId,
        orderItemId: locked.item.id,
        productId: locked.item.productId,
        shipmentId: shipmentResult.shipment.id,
        trackingCode: shipmentResult.shipment.tracking_code,
      });
    }

    if (!reservation) {
      throw new PermanentInventoryError('Inventory reservation was not found after reserve', 'RESERVATION_MISSING');
    }
    const confirmed = await withSpan(SPAN_INVENTORY_CONFIRM, () => this.inventories.confirmReservation(tx, reservation));
    this.logger.log({
      msg: 'Inventory confirmed',
      context: PhysicalService.name,
      orderId: input.orderId,
      orderItemId: locked.item.id,
      inventoryId: inventory.id,
      reservationId: confirmed.id,
    });

    await physicalFulfillmentTestHooks.beforeCommit?.();
    return {
      inventoryId: inventory.id,
      reservationId: confirmed.id,
      shipmentId: shipmentResult.shipment.id,
      trackingCode: shipmentResult.shipment.tracking_code,
      productId: locked.item.productId,
      quantity: locked.item.quantity,
      reserved,
      shipmentCreated: shipmentResult.created,
    };
  }

  async assertCompletedFulfillment(
    orderItemId: string,
    productId: string,
    quantity: number,
  ): Promise<PhysicalFulfillmentResult> {
    const item = await this.prisma.orderItem.findUnique({
      where: { id: orderItemId },
      include: { inventoryReservation: true, shipment: true },
    });
    if (!item) {
      throw new PermanentPhysicalFulfillmentError('Completed physical item was not found', 'INCONSISTENT_PHYSICAL_FULFILLMENT');
    }
    if (!item.inventoryReservation || !item.shipment) {
      throw new PermanentPhysicalFulfillmentError(
        'Completed physical item is missing a reservation or shipment',
        'INCONSISTENT_PHYSICAL_FULFILLMENT',
      );
    }
    if (item.processingToken || item.processingExpiresAt) {
      throw new PermanentPhysicalFulfillmentError(
        'Completed physical item still has processing ownership',
        'INCONSISTENT_PHYSICAL_FULFILLMENT',
      );
    }
    const inventory = await this.prisma.inventory.findUnique({ where: { productId } });
    if (!inventory) {
      throw new PermanentPhysicalFulfillmentError('Completed physical item is missing inventory', 'INVENTORY_NOT_FOUND');
    }
    this.inventories.assertMatchingReservation(
      {
        id: item.inventoryReservation.id,
        inventory_id: item.inventoryReservation.inventoryId,
        order_item_id: item.inventoryReservation.orderItemId,
        quantity: item.inventoryReservation.quantity,
        status: item.inventoryReservation.status,
        reserved_at: item.inventoryReservation.reservedAt,
        confirmed_at: item.inventoryReservation.confirmedAt,
        released_at: item.inventoryReservation.releasedAt,
      },
      { inventoryId: inventory.id, orderItemId, quantity },
    );
    if (item.inventoryReservation.status !== ReservationStatus.CONFIRMED) {
      throw new PermanentPhysicalFulfillmentError(
        'Completed physical item does not have a confirmed reservation',
        'INCONSISTENT_PHYSICAL_FULFILLMENT',
      );
    }
    this.shipments.assertMatchingShipment(item.shipment, orderItemId);
    if (item.productId !== productId || item.quantity !== quantity) {
      throw new PermanentPhysicalFulfillmentError(
        'Completed physical item does not match persisted product identity',
        'INCONSISTENT_PHYSICAL_FULFILLMENT',
      );
    }
    return {
      inventoryId: inventory.id,
      reservationId: item.inventoryReservation.id,
      shipmentId: item.shipment.id,
      trackingCode: item.shipment.trackingCode,
      productId,
      quantity,
      reserved: false,
      shipmentCreated: false,
    };
  }
}

export function isPermanentPhysicalError(error: unknown): boolean {
  return (
    error instanceof PermanentPhysicalFulfillmentError ||
    error instanceof PermanentInventoryError ||
    error instanceof PermanentShipmentError
  );
}

export type { LockedReservation, LockedShipment };
