import { createHash } from 'node:crypto';
import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { Prisma, ProductStatus, ProductType } from '../../database/generated/client.js';
import type { PrismaService } from '../../database/prisma.service.js';
import type { OutboxService } from '../../infrastructure/outbox/services/outbox.service.js';
import { OrdersService } from './orders.service.js';

const customerId = '11111111-1111-4111-8111-000000000001';
const digitalId = '22222222-2222-4222-8222-000000000001';
const physicalId = '22222222-2222-4222-8222-000000000007';

describe('OrdersService', () => {
  const tx = {
    customer: { findUnique: vi.fn() },
    product: { findMany: vi.fn() },
    order: { create: vi.fn() },
    payment: { create: vi.fn() },
    orderEvent: { create: vi.fn() },
  };
  const prisma = {
    $transaction: vi.fn(),
    order: { findUnique: vi.fn(), findMany: vi.fn(), count: vi.fn() },
  };
  const outbox = { insert: vi.fn() };
  const service = new OrdersService(prisma as unknown as PrismaService, outbox as unknown as OutboxService);

  beforeEach(() => {
    vi.clearAllMocks();
    prisma.order.findUnique.mockResolvedValue(null);
    prisma.$transaction.mockImplementation(async (arg: unknown) => {
      if (typeof arg === 'function') return (arg as (client: typeof tx) => unknown)(tx);
      return arg;
    });
  });

  const dto = {
    customerId,
    items: [
      { productId: digitalId, quantity: 1 },
      { productId: physicalId, quantity: 2 },
    ],
  };

  const existingOrder = {
    id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    customerId,
    status: 'PENDING',
    totalAmount: 1090000n,
    createdAt: new Date('2026-12-30T16:10:00.000Z'),
    requestHash: createHash('sha256')
      .update(
        JSON.stringify({
          customerId,
          items: [...dto.items]
            .map((item) => ({ productId: item.productId, quantity: item.quantity }))
            .toSorted((left, right) => left.productId.localeCompare(right.productId)),
        }),
      )
      .digest('hex'),
    payment: { status: 'PENDING' },
  };

  it('requires an Idempotency-Key header', async () => {
    await expect(service.create(dto, undefined)).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rejects duplicate product IDs', async () => {
    await expect(
      service.create({ customerId, items: [{ productId: digitalId, quantity: 1 }, { productId: digitalId, quantity: 1 }] }, 'key-1'),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rejects a missing customer', async () => {
    tx.customer.findUnique.mockResolvedValue(null);
    await expect(service.create(dto, 'key-1')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('rejects a missing product', async () => {
    tx.customer.findUnique.mockResolvedValue({ id: customerId });
    tx.product.findMany.mockResolvedValue([]);
    await expect(service.create(dto, 'key-1')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('rejects an inactive product', async () => {
    tx.customer.findUnique.mockResolvedValue({ id: customerId });
    tx.product.findMany.mockResolvedValue([
      { id: digitalId, status: ProductStatus.INACTIVE, type: ProductType.DIGITAL, price: 450000n, subscriptionDurationDays: null },
      { id: physicalId, status: ProductStatus.ACTIVE, type: ProductType.PHYSICAL, price: 320000n, subscriptionDurationDays: null },
    ]);
    await expect(service.create(dto, 'key-1')).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rejects an invalid DIGITAL quantity', async () => {
    tx.customer.findUnique.mockResolvedValue({ id: customerId });
    tx.product.findMany.mockResolvedValue([
      { id: digitalId, status: ProductStatus.ACTIVE, type: ProductType.DIGITAL, price: 450000n, subscriptionDurationDays: null },
    ]);
    await expect(
      service.create({ customerId, items: [{ productId: digitalId, quantity: 2 }] }, 'key-1'),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('calculates totals on the server and serializes BIGINT values', async () => {
    const createdAt = new Date('2026-12-30T16:10:00.000Z');
    tx.customer.findUnique.mockResolvedValue({ id: customerId });
    tx.product.findMany.mockResolvedValue([
      { id: digitalId, status: ProductStatus.ACTIVE, type: ProductType.DIGITAL, price: 450000n, subscriptionDurationDays: null },
      { id: physicalId, status: ProductStatus.ACTIVE, type: ProductType.PHYSICAL, price: 320000n, subscriptionDurationDays: null },
    ]);
    tx.order.create.mockResolvedValue({
      id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      customerId,
      status: 'PENDING',
      totalAmount: 1090000n,
      createdAt,
    });
    tx.payment.create.mockResolvedValue({
      id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      reference: 'pay_aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      status: 'PENDING',
    });
    tx.orderEvent.create.mockResolvedValue({});
    outbox.insert.mockResolvedValue({});

    await expect(service.create(dto, 'key-1')).resolves.toEqual({
      created: true,
      order: {
        id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        customerId,
        status: 'PENDING',
        paymentStatus: 'PENDING',
        totalAmount: '1090000',
        createdAt: createdAt.toISOString(),
      },
    });
    expect(tx.order.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ totalAmount: 1090000n }),
      }),
    );
  });

  it('returns the existing order for the same key and request without revalidating products', async () => {
    prisma.order.findUnique.mockResolvedValue(existingOrder);
    tx.product.findMany.mockResolvedValue([
      { id: digitalId, status: ProductStatus.INACTIVE, type: ProductType.DIGITAL, price: 1n, subscriptionDurationDays: null },
    ]);

    await expect(service.create(dto, 'same-key')).resolves.toMatchObject({ created: false, order: { id: existingOrder.id } });
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('returns 409 when an existing key is reused with a different request', async () => {
    prisma.order.findUnique.mockResolvedValue({ ...existingOrder, requestHash: 'different' });
    await expect(service.create(dto, 'same-key')).rejects.toBeInstanceOf(ConflictException);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('returns the existing order after losing a unique constraint race', async () => {
    prisma.$transaction.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
        code: 'P2002',
        clientVersion: '7.10.1',
        meta: { target: ['customer_id', 'idempotency_key'] },
      }),
    );
    prisma.order.findUnique.mockResolvedValueOnce(null).mockResolvedValueOnce(existingOrder);

    await expect(service.create(dto, 'same-key')).resolves.toMatchObject({ created: false });
  });

  it('returns 409 for the same key and a different request after a unique constraint race', async () => {
    prisma.$transaction.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
        code: 'P2002',
        clientVersion: '7.10.1',
        meta: { target: ['customer_id', 'idempotency_key'] },
      }),
    );
    prisma.order.findUnique.mockResolvedValueOnce(null).mockResolvedValueOnce({ ...existingOrder, requestHash: 'different' });

    await expect(service.create(dto, 'same-key')).rejects.toBeInstanceOf(ConflictException);
  });

  it('does not treat unrelated unique constraint violations as idempotent replays', async () => {
    const unrelated = new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
      code: 'P2002',
      clientVersion: '7.10.1',
      meta: { target: ['reference'] },
    });
    prisma.$transaction.mockRejectedValue(unrelated);
    await expect(service.create(dto, 'same-key')).rejects.toBe(unrelated);
  });
});
