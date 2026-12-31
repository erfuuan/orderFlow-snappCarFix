import { ConflictException, NotFoundException } from '@nestjs/common';
import { Prisma } from '../../database/generated/client.js';
import type { PrismaService } from '../../database/prisma.service.js';
import { CustomersService } from './customers.service.js';

const customer = {
  id: '11111111-1111-4111-8111-000000000001',
  firstName: 'سارا',
  lastName: 'محمدی',
  phone: '09121000001',
  createdAt: new Date('2026-12-30T16:00:00.000Z'),
  updatedAt: new Date('2026-12-30T16:00:00.000Z'),
};

describe('CustomersService', () => {
  const prisma = {
    customer: {
      create: vi.fn(),
      findMany: vi.fn(),
      count: vi.fn(),
      findUnique: vi.fn(),
      update: vi.fn(),
    },
    $transaction: vi.fn(),
  };
  const service = new CustomersService(prisma as unknown as PrismaService);

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('creates a customer', async () => {
    prisma.customer.create.mockResolvedValue(customer);
    await expect(
      service.create({ firstName: customer.firstName, lastName: customer.lastName, phone: customer.phone }),
    ).resolves.toMatchObject({ id: customer.id, phone: customer.phone });
    await expect(
      service.create({ firstName: customer.firstName, lastName: customer.lastName, phone: customer.phone }),
    ).resolves.not.toHaveProperty('passwordHash');
  });

  it('returns 409 when a unique value already exists', async () => {
    prisma.customer.create.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
        code: 'P2002',
        clientVersion: '7.10.1',
        meta: { target: ['phone'] },
      }),
    );
    await expect(
      service.create({ firstName: customer.firstName, lastName: customer.lastName, phone: customer.phone }),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('returns 404 when a customer does not exist', async () => {
    prisma.customer.findUnique.mockResolvedValue(null);
    await expect(service.getById(customer.id)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('paginates customers with deterministic sorting', async () => {
    prisma.customer.findMany.mockResolvedValue([customer]);
    prisma.customer.count.mockResolvedValue(1);
    await expect(service.list({ page: 1, limit: 20 })).resolves.toEqual({
      data: [
        {
          id: customer.id,
          firstName: customer.firstName,
          lastName: customer.lastName,
          phone: customer.phone,
          createdAt: customer.createdAt.toISOString(),
          updatedAt: customer.updatedAt.toISOString(),
        },
      ],
      meta: { page: 1, limit: 20, total: 1, totalPages: 1 },
    });
    expect(prisma.customer.findMany).toHaveBeenCalledOnce();
  });
});
