import { BadRequestException } from '@nestjs/common';
import { ProductStatus, ProductType } from '../../database/generated/client.js';
import type { PrismaService } from '../../database/prisma.service.js';
import { ProductsService } from './products.service.js';

const now = new Date('2026-12-30T16:00:00.000Z');

function product(overrides: Record<string, unknown> = {}) {
  return {
    id: '22222222-2222-4222-8222-000000000001',
    name: 'گزارش کارشناسی دیجیتال خودرو',
    description: null,
    type: ProductType.DIGITAL,
    price: 450000n,
    subscriptionDurationDays: null,
    metadata: null,
    status: ProductStatus.ACTIVE,
    createdAt: now,
    updatedAt: now,
    inventory: null,
    ...overrides,
  };
}

describe('ProductsService', () => {
  const tx = {
    product: {
      create: vi.fn(),
      findUniqueOrThrow: vi.fn(),
    },
    inventory: {
      create: vi.fn(),
    },
  };
  const prisma = {
    $transaction: vi.fn(async (arg: unknown) => {
      if (typeof arg === 'function') return arg(tx);
      return arg;
    }),
    product: {
      findMany: vi.fn(),
      count: vi.fn(),
      findUnique: vi.fn(),
      update: vi.fn(),
    },
  };
  const service = new ProductsService(prisma as unknown as PrismaService);

  beforeEach(() => {
    vi.clearAllMocks();
    prisma.$transaction.mockImplementation(async (arg: unknown) => {
      if (typeof arg === 'function') return (arg as (client: typeof tx) => unknown)(tx);
      return arg;
    });
  });

  it('creates a DIGITAL product', async () => {
    tx.product.create.mockResolvedValue(product());
    tx.product.findUniqueOrThrow.mockResolvedValue(product());
    await expect(
      service.create({ name: 'گزارش کارشناسی دیجیتال خودرو', type: ProductType.DIGITAL, price: '450000' }),
    ).resolves.toMatchObject({ type: ProductType.DIGITAL, price: '450000', inventory: null });
    expect(tx.inventory.create).not.toHaveBeenCalled();
  });

  it('creates a SUBSCRIPTION product', async () => {
    const row = product({
      type: ProductType.SUBSCRIPTION,
      subscriptionDurationDays: 30,
      name: 'اشتراک یک‌ماهه خدمات خودرو',
      price: 980000n,
    });
    tx.product.create.mockResolvedValue(row);
    tx.product.findUniqueOrThrow.mockResolvedValue(row);
    await expect(
      service.create({
        name: 'اشتراک یک‌ماهه خدمات خودرو',
        type: ProductType.SUBSCRIPTION,
        price: '980000',
        subscriptionDurationDays: 30,
      }),
    ).resolves.toMatchObject({ type: ProductType.SUBSCRIPTION, subscriptionDurationDays: 30 });
  });

  it('creates a PHYSICAL product with inventory in one transaction', async () => {
    const row = product({
      type: ProductType.PHYSICAL,
      name: 'فیلتر روغن',
      price: 320000n,
      inventory: { id: '33333333-3333-4333-8333-000000000001', availableQuantity: 25, reservedQuantity: 0 },
    });
    tx.product.create.mockResolvedValue(row);
    tx.inventory.create.mockResolvedValue(row.inventory);
    tx.product.findUniqueOrThrow.mockResolvedValue(row);
    await expect(
      service.create({
        name: 'فیلتر روغن',
        type: ProductType.PHYSICAL,
        price: '320000',
        initialInventoryQuantity: 25,
      }),
    ).resolves.toMatchObject({ availableQuantity: 25 });
    expect(tx.inventory.create).toHaveBeenCalledOnce();
  });

  it('rejects invalid product-specific fields', async () => {
    await expect(
      service.create({
        name: 'گزارش کارشناسی دیجیتال خودرو',
        type: ProductType.DIGITAL,
        price: '450000',
        initialInventoryQuantity: 1,
      }),
    ).rejects.toBeInstanceOf(BadRequestException);

    await expect(
      service.create({
        name: 'اشتراک یک‌ماهه خدمات خودرو',
        type: ProductType.SUBSCRIPTION,
        price: '980000',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);

    await expect(
      service.create({
        name: 'فیلتر روغن',
        type: ProductType.PHYSICAL,
        price: '320000',
        subscriptionDurationDays: 30,
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rejects a negative price', async () => {
    await expect(
      service.create({ name: 'گزارش کارشناسی دیجیتال خودرو', type: ProductType.DIGITAL, price: '-1' }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rolls back when inventory creation fails', async () => {
    tx.product.create.mockResolvedValue(product({ type: ProductType.PHYSICAL }));
    tx.inventory.create.mockRejectedValue(new Error('inventory insert failed'));
    await expect(
      service.create({
        name: 'فیلتر روغن',
        type: ProductType.PHYSICAL,
        price: '320000',
        initialInventoryQuantity: 5,
      }),
    ).rejects.toThrow('inventory insert failed');
    expect(prisma.$transaction).toHaveBeenCalledOnce();
  });
});
