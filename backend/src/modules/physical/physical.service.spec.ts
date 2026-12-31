import type { PrismaService } from '../../database/prisma.service.js';
import type { FulfillmentService } from '../fulfillment/fulfillment.service.js';
import { InsufficientInventoryError } from '../inventories/inventories.service.js';
import type { InventoriesService } from '../inventories/inventories.service.js';
import type { OrderEventsService } from '../order-events/order-events.service.js';
import type { ShipmentsService } from '../shipments/shipments.service.js';
import { PermanentPhysicalFulfillmentError, PhysicalService } from './physical.service.js';

describe('PhysicalService', () => {
  const prisma = {
    orderItem: { findUnique: vi.fn() },
    inventory: { findUnique: vi.fn() },
  };
  const fulfillment = { lockOrderPaymentAndItem: vi.fn() };
  const inventories = {
    lockByProductId: vi.fn(),
    lockReservation: vi.fn(),
    reserveAtomically: vi.fn(),
    createReservation: vi.fn(),
    reuseReleasedReservation: vi.fn(),
    confirmReservation: vi.fn(),
    assertMatchingReservation: vi.fn(),
  };
  const shipments = {
    createForOrderItem: vi.fn(),
    assertMatchingShipment: vi.fn(),
  };
  const orderEvents = { append: vi.fn() };
  const service = new PhysicalService(
    prisma as unknown as PrismaService,
    fulfillment as unknown as FulfillmentService,
    inventories as unknown as InventoriesService,
    shipments as unknown as ShipmentsService,
    orderEvents as unknown as OrderEventsService,
  );
  const tx = {} as never;

  beforeEach(() => vi.clearAllMocks());

  it('reserves inventory from persisted quantity and confirms after shipment creation', async () => {
    fulfillment.lockOrderPaymentAndItem.mockResolvedValue({
      order: { id: 'o1', customerId: 'c1', status: 'PROCESSING' },
      payment: { id: 'p1', status: 'SUCCEEDED' },
      item: {
        id: 'i1',
        productId: 'prod',
        productType: 'PHYSICAL',
        quantity: 2,
        processingToken: 'token',
      },
      leaseValid: true,
    });
    inventories.lockByProductId.mockResolvedValue({ id: 'inv', product_id: 'prod' });
    inventories.lockReservation.mockResolvedValue(null);
    inventories.createReservation.mockResolvedValue({
      id: 'res',
      inventory_id: 'inv',
      order_item_id: 'i1',
      quantity: 2,
      status: 'RESERVED',
    });
    shipments.createForOrderItem.mockResolvedValue({
      created: true,
      shipment: { id: 'shp', tracking_code: 'OF-I1', status: 'CREATED' },
    });
    inventories.confirmReservation.mockResolvedValue({ id: 'res', status: 'CONFIRMED' });

    await expect(
      service.fulfill(tx, { orderId: 'o1', orderItemId: 'i1', processingToken: 'token', correlationId: 'o1' }),
    ).resolves.toMatchObject({ reservationId: 'res', shipmentId: 'shp', reserved: true, shipmentCreated: true });
    expect(inventories.reserveAtomically).toHaveBeenCalledWith(tx, 'prod', 2);
    expect(orderEvents.append).toHaveBeenCalledTimes(2);
  });

  it('does not decrement inventory again for an existing RESERVED reservation', async () => {
    fulfillment.lockOrderPaymentAndItem.mockResolvedValue({
      order: { id: 'o1', customerId: 'c1', status: 'PROCESSING' },
      payment: { id: 'p1', status: 'SUCCEEDED' },
      item: { id: 'i1', productId: 'prod', productType: 'PHYSICAL', quantity: 1, processingToken: 'token' },
      leaseValid: true,
    });
    inventories.lockByProductId.mockResolvedValue({ id: 'inv', product_id: 'prod' });
    inventories.lockReservation.mockResolvedValue({
      id: 'res',
      inventory_id: 'inv',
      order_item_id: 'i1',
      quantity: 1,
      status: 'RESERVED',
    });
    shipments.createForOrderItem.mockResolvedValue({
      created: false,
      shipment: { id: 'shp', tracking_code: 'OF-I1', status: 'CREATED' },
    });
    inventories.confirmReservation.mockResolvedValue({ id: 'res', status: 'CONFIRMED' });

    await service.fulfill(tx, { orderId: 'o1', orderItemId: 'i1', processingToken: 'token', correlationId: 'o1' });
    expect(inventories.reserveAtomically).not.toHaveBeenCalled();
    expect(inventories.createReservation).not.toHaveBeenCalled();
  });

  it('rejects a completed item with inconsistent fulfillment effects', async () => {
    prisma.orderItem.findUnique.mockResolvedValue({
      id: 'i1',
      productId: 'prod',
      quantity: 1,
      processingToken: null,
      processingExpiresAt: null,
      inventoryReservation: null,
      shipment: null,
    });
    await expect(service.assertCompletedFulfillment('i1', 'prod', 1)).rejects.toBeInstanceOf(
      PermanentPhysicalFulfillmentError,
    );
  });

  it('surfaces insufficient inventory from the inventory service', async () => {
    fulfillment.lockOrderPaymentAndItem.mockResolvedValue({
      order: { id: 'o1', customerId: 'c1', status: 'PROCESSING' },
      payment: { id: 'p1', status: 'SUCCEEDED' },
      item: { id: 'i1', productId: 'prod', productType: 'PHYSICAL', quantity: 3, processingToken: 'token' },
      leaseValid: true,
    });
    inventories.lockByProductId.mockResolvedValue({ id: 'inv', product_id: 'prod' });
    inventories.lockReservation.mockResolvedValue(null);
    inventories.reserveAtomically.mockRejectedValue(new InsufficientInventoryError());
    await expect(
      service.fulfill(tx, { orderId: 'o1', orderItemId: 'i1', processingToken: 'token', correlationId: 'o1' }),
    ).rejects.toBeInstanceOf(InsufficientInventoryError);
  });
});
