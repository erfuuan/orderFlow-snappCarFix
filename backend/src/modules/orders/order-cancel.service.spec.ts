import { ConflictException, NotFoundException } from '@nestjs/common';
import { OrderStatus, PaymentStatus } from '../../database/generated/client.js';
import type { PrismaService } from '../../database/prisma.service.js';
import type { OrderEventsService } from '../order-events/order-events.service.js';
import { OrderCancelService } from './order-cancel.service.js';
import type { OrdersService } from './orders.service.js';

describe('OrderCancelService', () => {
  const tx = {
    $queryRaw: vi.fn(),
    $executeRaw: vi.fn(),
    digitalEntitlement: { count: vi.fn() },
    subscriptionActivation: { count: vi.fn() },
    inventoryReservation: { count: vi.fn() },
    shipment: { count: vi.fn() },
  };
  const prisma = { $transaction: vi.fn() };
  const orderEvents = { append: vi.fn() };
  const orders = { getById: vi.fn() };
  const service = new OrderCancelService(
    prisma as unknown as PrismaService,
    orderEvents as unknown as OrderEventsService,
    orders as unknown as OrdersService,
  );
  const orderId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const customerId = '11111111-1111-4111-8111-000000000001';
  const paymentId = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
  const itemId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

  beforeEach(() => {
    vi.clearAllMocks();
    prisma.$transaction.mockImplementation(async (arg: unknown) => {
      if (typeof arg === 'function') return (arg as (client: typeof tx) => unknown)(tx);
      return arg;
    });
    orders.getById.mockResolvedValue({ id: orderId, status: OrderStatus.CANCELLED, payment: { status: PaymentStatus.CANCELLED } });
    tx.digitalEntitlement.count.mockResolvedValue(0);
    tx.subscriptionActivation.count.mockResolvedValue(0);
    tx.inventoryReservation.count.mockResolvedValue(0);
    tx.shipment.count.mockResolvedValue(0);
  });

  it('returns 404 when the order does not exist', async () => {
    tx.$queryRaw.mockResolvedValueOnce([]);
    await expect(service.cancel(orderId, customerId)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('returns the existing cancelled order without writing a second event', async () => {
    tx.$queryRaw
      .mockResolvedValueOnce([{ id: orderId, customer_id: customerId, status: OrderStatus.CANCELLED }])
      .mockResolvedValueOnce([{ id: paymentId, status: PaymentStatus.CANCELLED, attempts: 0, paid_at: null, processing_token: null }])
      .mockResolvedValueOnce([{ id: itemId, status: 'CANCELLED' }]);
    await expect(service.cancel(orderId, customerId)).resolves.toMatchObject({ status: OrderStatus.CANCELLED });
    expect(tx.$executeRaw).not.toHaveBeenCalled();
    expect(orderEvents.append).not.toHaveBeenCalled();
  });

  it('returns 409 when payment processing has started', async () => {
    tx.$queryRaw
      .mockResolvedValueOnce([{ id: orderId, customer_id: customerId, status: OrderStatus.PAYMENT_PROCESSING }])
      .mockResolvedValueOnce([
        { id: paymentId, status: PaymentStatus.PROCESSING, attempts: 1, paid_at: null, processing_token: paymentId },
      ])
      .mockResolvedValueOnce([{ id: itemId, status: 'PENDING' }]);
    await expect(service.cancel(orderId, customerId)).rejects.toBeInstanceOf(ConflictException);
    expect(orderEvents.append).not.toHaveBeenCalled();
  });

  it('cancels an eligible pending order', async () => {
    tx.$queryRaw
      .mockResolvedValueOnce([{ id: orderId, customer_id: customerId, status: OrderStatus.PENDING }])
      .mockResolvedValueOnce([{ id: paymentId, status: PaymentStatus.PENDING, attempts: 0, paid_at: null, processing_token: null }])
      .mockResolvedValueOnce([{ id: itemId, status: 'PENDING' }]);
    tx.$executeRaw.mockResolvedValueOnce(1).mockResolvedValueOnce(1).mockResolvedValueOnce(1);
    await expect(service.cancel(orderId, customerId)).resolves.toMatchObject({ status: OrderStatus.CANCELLED });
    expect(orderEvents.append).toHaveBeenCalledWith(
      expect.objectContaining({ eventType: 'ORDER_CANCELLED', previousStatus: 'PENDING', newStatus: 'CANCELLED' }),
      tx,
    );
  });
});
