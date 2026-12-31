import { BadRequestException, NotFoundException } from '@nestjs/common';
import type { PrismaService } from '../../database/prisma.service.js';
import type { OrderEventsService } from '../order-events/order-events.service.js';
import { InventoriesService } from './inventories.service.js';

describe('InventoriesService', () => {
  const prisma = {
    inventory: { findMany: vi.fn(), count: vi.fn(), findUnique: vi.fn() },
    $queryRaw: vi.fn(),
  };
  const orderEvents = { append: vi.fn() };
  const service = new InventoriesService(prisma as unknown as PrismaService, orderEvents as unknown as OrderEventsService);

  beforeEach(() => vi.clearAllMocks());

  it('lists inventories with product names', async () => {
    prisma.inventory.findMany.mockResolvedValue([
      {
        id: 'inv1',
        productId: 'p1',
        availableQuantity: 4,
        reservedQuantity: 1,
        createdAt: new Date('2026-12-31T00:00:00.000Z'),
        updatedAt: new Date('2026-12-31T00:00:00.000Z'),
        product: { name: 'Brake pad' },
      },
    ]);
    prisma.inventory.count.mockResolvedValue(1);
    await expect(service.list({ page: 1, limit: 20 })).resolves.toMatchObject({
      data: [{ id: 'inv1', productName: 'Brake pad', availableQuantity: 4 }],
      meta: { total: 1 },
    });
  });

  it('returns 404 when restocking a missing inventory', async () => {
    prisma.$queryRaw.mockResolvedValue([]);
    prisma.inventory.findUnique.mockResolvedValue(null);
    await expect(service.restock('missing', 2)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('rejects restock overflow', async () => {
    prisma.$queryRaw.mockResolvedValue([]);
    prisma.inventory.findUnique.mockResolvedValue({ id: 'inv1' });
    await expect(service.restock('inv1', 2)).rejects.toBeInstanceOf(BadRequestException);
  });
});
