import { NotFoundException } from '@nestjs/common';
import type { PrismaService } from '../../database/prisma.service.js';
import { DigitalService, PermanentDigitalFulfillmentError } from './digital.service.js';

describe('DigitalService', () => {
  const prisma = {
    digitalEntitlement: { findMany: vi.fn(), count: vi.fn(), findUnique: vi.fn() },
    customer: { findMany: vi.fn(), findUnique: vi.fn() },
  };
  const service = new DigitalService(prisma as unknown as PrismaService);

  beforeEach(() => vi.clearAllMocks());

  it('lists entitlements with customer names and pagination', async () => {
    prisma.digitalEntitlement.findMany.mockResolvedValue([
      {
        id: 'e1',
        customerId: 'c1',
        productId: 'p1',
        orderItemId: 'i1',
        status: 'ACTIVE',
        grantedAt: new Date('2026-12-31T00:00:00.000Z'),
        revokedAt: null,
        createdAt: new Date('2026-12-31T00:00:00.000Z'),
        updatedAt: new Date('2026-12-31T00:00:00.000Z'),
        product: { name: 'Ebook' },
        orderItem: { orderId: 'o1' },
      },
    ]);
    prisma.digitalEntitlement.count.mockResolvedValue(1);
    prisma.customer.findMany.mockResolvedValue([{ id: 'c1', firstName: 'Ada', lastName: 'Lovelace' }]);

    await expect(service.list({ page: 1, limit: 20 })).resolves.toMatchObject({
      data: [{ id: 'e1', customerName: 'Ada Lovelace', productName: 'Ebook', orderId: 'o1' }],
      meta: { total: 1, page: 1, limit: 20 },
    });
  });

  it('returns 404 when an entitlement is missing', async () => {
    prisma.digitalEntitlement.findUnique.mockResolvedValue(null);
    await expect(service.getById('missing')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('rejects an inconsistent existing entitlement', async () => {
    const tx = {
      orderItem: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'i1',
          orderId: 'o1',
          productId: 'p1',
          productType: 'DIGITAL',
          quantity: 1,
        }),
      },
      order: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'o1',
          customerId: 'c1',
          payment: { status: 'SUCCEEDED' },
        }),
      },
      digitalEntitlement: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'e1',
          customerId: 'other',
          productId: 'p1',
          orderItemId: 'i1',
        }),
        create: vi.fn(),
      },
    };

    await expect(service.createEntitlement(tx as never, { orderId: 'o1', orderItemId: 'i1' })).rejects.toBeInstanceOf(
      PermanentDigitalFulfillmentError,
    );
    expect(tx.digitalEntitlement.create).not.toHaveBeenCalled();
  });
});
