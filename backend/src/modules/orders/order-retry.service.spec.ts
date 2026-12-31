import { ConflictException, NotFoundException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { OrderStatus, PaymentStatus } from '../../database/generated/client.js';
import type { PrismaService } from '../../database/prisma.service.js';
import type { OutboxService } from '../../infrastructure/outbox/services/outbox.service.js';
import type { OrderEventsService } from '../order-events/order-events.service.js';
import { OrderRetryService } from './order-retry.service.js';

describe('OrderRetryService', () => {
  const tx = {
    $queryRaw: vi.fn(),
    $executeRaw: vi.fn(),
    orderItem: { findUnique: vi.fn(), findMany: vi.fn() },
    order: { update: vi.fn() },
    digitalEntitlement: { findUnique: vi.fn() },
    subscriptionActivation: { findUnique: vi.fn() },
  };
  const prisma = { $transaction: vi.fn() };
  const outbox = { insert: vi.fn() };
  const orderEvents = { append: vi.fn() };
  const config = {
    getOrThrow: vi.fn((key: string) => (key.endsWith('additionalAttempts') ? 3 : 12)),
  };
  const service = new OrderRetryService(
    prisma as unknown as PrismaService,
    outbox as unknown as OutboxService,
    orderEvents as unknown as OrderEventsService,
    config as unknown as ConfigService,
  );
  const orderId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const itemId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  const customerId = '11111111-1111-4111-8111-000000000001';

  beforeEach(() => {
    vi.clearAllMocks();
    prisma.$transaction.mockImplementation(async (arg: unknown) => {
      if (typeof arg === 'function') return (arg as (client: typeof tx) => unknown)(tx);
      return arg;
    });
  });

  it('returns 404 when the order does not exist', async () => {
    tx.$queryRaw.mockResolvedValueOnce([]);
    await expect(service.retryOrder(orderId, customerId)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('returns 409 when payment has not succeeded', async () => {
    tx.$queryRaw
      .mockResolvedValueOnce([
        { id: orderId, customer_id: customerId, status: OrderStatus.FAILED, failure_reason: 'failed', completed_at: null },
      ])
      .mockResolvedValueOnce([{ id: 'pay', status: PaymentStatus.FAILED }]);
    await expect(service.retryOrder(orderId, customerId)).rejects.toBeInstanceOf(ConflictException);
  });

  it('returns 404 when the item does not belong to the order', async () => {
    tx.$queryRaw
      .mockResolvedValueOnce([
        { id: orderId, customer_id: customerId, status: OrderStatus.FAILED, failure_reason: 'failed', completed_at: null },
      ])
      .mockResolvedValueOnce([{ id: 'pay', status: PaymentStatus.SUCCEEDED }]);
    tx.orderItem.findUnique.mockResolvedValue({ id: itemId, orderId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc' });
    await expect(service.retryItem(orderId, itemId, customerId)).rejects.toBeInstanceOf(NotFoundException);
  });
});
