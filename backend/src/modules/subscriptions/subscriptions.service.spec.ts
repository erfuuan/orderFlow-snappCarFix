import { NotFoundException } from '@nestjs/common';
import type { PrismaService } from '../../database/prisma.service.js';
import type { FulfillmentService } from '../fulfillment/fulfillment.service.js';
import { SubscriptionsService } from './subscriptions.service.js';

describe('SubscriptionsService', () => {
  const prisma = {
    $queryRaw: vi.fn(),
    subscription: { findUnique: vi.fn() },
    subscriptionActivation: { findMany: vi.fn(), count: vi.fn(), findUnique: vi.fn() },
  };
  const service = new SubscriptionsService(
    prisma as unknown as PrismaService,
    {} as FulfillmentService,
  );

  beforeEach(() => vi.clearAllMocks());

  it('lists subscriptions with effective status and pagination', async () => {
    prisma.$queryRaw.mockResolvedValue([
      {
        id: 's1',
        customer_id: 'c1',
        customer_name: 'Ada',
        product_id: 'p1',
        product_name: 'Support',
        effective_status: 'EXPIRED',
        starts_at: new Date('2026-01-01T00:00:00.000Z'),
        expires_at: new Date('2026-01-31T00:00:00.000Z'),
        remaining_validity_ms: 0,
        activation_count: 1,
        created_at: new Date('2026-01-01T00:00:00.000Z'),
        updated_at: new Date('2026-01-01T00:00:00.000Z'),
        total: 1,
      },
    ]);

    await expect(service.list({ page: 1, limit: 20 })).resolves.toMatchObject({
      data: [{ id: 's1', customerName: 'Ada', status: 'EXPIRED', activationCount: 1 }],
      meta: { total: 1, page: 1, limit: 20 },
    });
  });

  it('returns 404 when a subscription is missing', async () => {
    prisma.$queryRaw.mockResolvedValue([]);
    await expect(service.getById('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('returns 404 when listing activations for a missing subscription', async () => {
    prisma.subscription.findUnique.mockResolvedValue(null);
    await expect(service.listActivations('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', { page: 1, limit: 20 })).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });
});
