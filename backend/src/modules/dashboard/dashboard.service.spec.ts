import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { BadRequestException, Logger } from '@nestjs/common';
import { PrismaPg } from '@prisma/adapter-pg';
import {
  OrderItemStatus,
  OrderStatus,
  PaymentStatus,
  PrismaClient,
  ProductType,
} from '../../database/generated/client.js';
import type { PrismaService } from '../../database/prisma.service.js';
import type { RedisService } from '../../infrastructure/redis/redis.service.js';
import {
  calculateChangePercentage,
  DashboardService,
  randomCacheTtlSeconds,
  resolveDashboardRange,
} from './dashboard.service.js';

const envFile = resolve(import.meta.dirname, '../../../../.env');
if (existsSync(envFile)) process.loadEnvFile(envFile);

describe('dashboard range and percentages', () => {
  it('defaults to the last 7 Asia/Tehran calendar days', () => {
    const now = new Date('2026-12-30T12:00:00.000Z');
    const range = resolveDashboardRange({}, now);
    expect(range.from.toISOString()).toBe('2026-12-23T20:30:00.000Z');
    expect(range.to.toISOString()).toBe('2026-12-30T20:30:00.000Z');
    expect(range.previousFrom.toISOString()).toBe('2026-12-16T20:30:00.000Z');
    expect(range.previousTo.toISOString()).toBe(range.from.toISOString());
  });

  it('normalizes identical predefined requests to the same cache hash', () => {
    const morning = resolveDashboardRange({ period: '7d' }, new Date('2026-12-30T06:00:00.000Z'));
    const evening = resolveDashboardRange({ period: '7d' }, new Date('2026-12-30T16:00:00.000Z'));
    expect(morning.cacheHash).toBe(evening.cacheHash);
  });

  it('accepts a custom exclusive range', () => {
    const range = resolveDashboardRange({ from: '2026-12-24', to: '2026-12-31' });
    expect(range.from.toISOString()).toBe('2026-12-23T20:30:00.000Z');
    expect(range.to.toISOString()).toBe('2026-12-30T20:30:00.000Z');
  });

  it('rejects incomplete, conflicting and invalid ranges', () => {
    expect(() => resolveDashboardRange({ from: '2026-12-24' })).toThrow(BadRequestException);
    expect(() => resolveDashboardRange({ period: '7d', from: '2026-12-24', to: '2026-12-31' })).toThrow(BadRequestException);
    expect(() => resolveDashboardRange({ from: '2026-12-31', to: '2026-12-24' })).toThrow(BadRequestException);
    expect(() => resolveDashboardRange({ from: '2026-12-24', to: '2026-12-24' })).toThrow(BadRequestException);
    expect(() => resolveDashboardRange({ from: '2025-01-01', to: '2026-01-03' })).toThrow(BadRequestException);
  });

  it('calculates percentage changes without Infinity or NaN', () => {
    expect(calculateChangePercentage(0, 0)).toBe(0);
    expect(calculateChangePercentage(10, 0)).toBeNull();
    expect(calculateChangePercentage(110, 100)).toBe(10);
    expect(calculateChangePercentage(87, 90)).toBe(-3.33);
    expect(calculateChangePercentage(21950000000n, 20000000000n)).toBe(9.75);
  });

  it('returns a randomized TTL between 60 and 180 seconds', () => {
    expect(randomCacheTtlSeconds(() => 0)).toBe(60);
    expect(randomCacheTtlSeconds(() => 0.999)).toBe(180);
    const samples = Array.from({ length: 40 }, () => randomCacheTtlSeconds());
    expect(samples.every((ttl) => ttl >= 60 && ttl <= 180)).toBe(true);
  });
});

describe('DashboardService cache', () => {
  const prisma = { $transaction: vi.fn() };
  const redis = {
    client: { get: vi.fn(), set: vi.fn() },
    createLock: vi.fn(),
  };
  const service = new DashboardService(prisma as unknown as PrismaService, redis as unknown as RedisService);
  const overview = {
    period: { from: '2026-12-23T20:30:00.000Z', to: '2026-12-30T20:30:00.000Z', timezone: 'Asia/Tehran' },
    summary: {
      totalRevenue: { value: '0', previousValue: '0', changePercentage: 0 },
      totalOrders: { value: 0, previousValue: 0, changePercentage: 0 },
      completedOrders: { value: 0, previousValue: 0, changePercentage: 0 },
      failedOrders: { value: 0, previousValue: 0, changePercentage: 0 },
    },
    orderTrend: [],
    itemTypeDistribution: { totalItems: 0, items: [] },
    fulfillmentStats: [],
    recentOrders: [],
    generatedAt: '2026-12-30T12:30:00.000Z',
  };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    redis.createLock.mockReturnValue({
      acquire: vi.fn().mockResolvedValue({ id: 'lock' }),
      release: vi.fn().mockResolvedValue(true),
    });
  });

  it('returns cached data on a cache hit', async () => {
    redis.client.get.mockResolvedValue(JSON.stringify(overview));
    await expect(service.getOverview({ period: '7d' })).resolves.toEqual(overview);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('calculates and stores data on a cache miss with a bounded TTL', async () => {
    redis.client.get.mockResolvedValue(null);
    redis.client.set.mockResolvedValue('OK');
    prisma.$transaction.mockResolvedValue(overview);
    await expect(service.getOverview({ period: '7d' })).resolves.toEqual(overview);
    expect(prisma.$transaction).toHaveBeenCalledOnce();
    expect(redis.client.set).toHaveBeenCalledWith(
      expect.stringMatching(/^orderflow:dashboard:overview:v1:[a-f0-9]{64}$/),
      JSON.stringify(overview),
      'EX',
      expect.any(Number),
    );
    const ttl = redis.client.set.mock.calls[0]?.[3] as number;
    expect(ttl).toBeGreaterThanOrEqual(60);
    expect(ttl).toBeLessThanOrEqual(180);
  });

  it('falls back to PostgreSQL when Redis is unavailable', async () => {
    redis.client.get.mockRejectedValue(new Error('redis down'));
    redis.client.set.mockRejectedValue(new Error('redis down'));
    redis.createLock.mockImplementation(() => {
      throw new Error('redis down');
    });
    prisma.$transaction.mockResolvedValue(overview);
    await expect(service.getOverview({ period: '7d' })).resolves.toEqual(overview);
    expect(prisma.$transaction).toHaveBeenCalledOnce();
  });
});

describe('DashboardService PostgreSQL aggregation', () => {
  const prisma = new PrismaClient({
    adapter: new PrismaPg({
      host: process.env.POSTGRES_HOST ?? 'localhost',
      port: Number(process.env.POSTGRES_PORT ?? 5432),
      user: process.env.POSTGRES_USER ?? 'orderflow',
      password: process.env.POSTGRES_PASSWORD ?? 'orderflow',
      database: process.env.POSTGRES_DB ?? 'orderflow',
    }),
  });
  const redis = {
    client: {
      get: vi.fn().mockResolvedValue(null),
      set: vi.fn().mockResolvedValue('OK'),
    },
    createLock: vi.fn().mockReturnValue({
      acquire: vi.fn().mockResolvedValue({ id: 'lock' }),
      release: vi.fn().mockResolvedValue(true),
    }),
  };
  const service = new DashboardService(prisma as unknown as PrismaService, redis as unknown as RedisService);

  const marker = `dash-${randomUUID()}`;
  const customerId = randomUUID();
  const digitalId = randomUUID();
  const subscriptionId = randomUUID();
  const physicalId = randomUUID();
  const createdOrderIds: string[] = [];

  beforeAll(async () => {
    vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    await prisma.$connect();
    await prisma.customer.create({
      data: { id: customerId, firstName: 'مشتری', lastName: 'داشبورد' },
    });
    await prisma.product.createMany({
      data: [
        { id: digitalId, name: `${marker}-digital`, type: ProductType.DIGITAL, price: 1000n },
        {
          id: subscriptionId,
          name: `${marker}-sub`,
          type: ProductType.SUBSCRIPTION,
          price: 2000n,
          subscriptionDurationDays: 30,
        },
        { id: physicalId, name: `${marker}-phys`, type: ProductType.PHYSICAL, price: 3000n },
      ],
    });
  });

  afterAll(async () => {
    if (createdOrderIds.length > 0) {
      await prisma.orderItem.deleteMany({ where: { orderId: { in: createdOrderIds } } });
      await prisma.payment.deleteMany({ where: { orderId: { in: createdOrderIds } } });
      await prisma.order.deleteMany({ where: { id: { in: createdOrderIds } } });
    }
    await prisma.product.deleteMany({ where: { id: { in: [digitalId, subscriptionId, physicalId] } } });
    await prisma.customer.deleteMany({ where: { id: customerId } });
    await prisma.$disconnect();
  });

  async function createOrder(input: {
    createdAt: Date;
    status: OrderStatus;
    amount: bigint;
    paymentStatus: PaymentStatus;
    paidAt?: Date | null;
    items: Array<{ productId: string; productType: ProductType; status: OrderItemStatus; amount: bigint }>;
  }) {
    const orderId = randomUUID();
    createdOrderIds.push(orderId);
    await prisma.order.create({
      data: {
        id: orderId,
        customerId,
        status: input.status,
        totalAmount: input.amount,
        idempotencyKey: `${marker}-${orderId}`,
        requestHash: 'a'.repeat(64),
        createdAt: input.createdAt,
        updatedAt: input.createdAt,
        payment: {
          create: {
            amount: input.amount,
            status: input.paymentStatus,
            reference: `pay_${orderId}`,
            paidAt: input.paidAt ?? null,
            createdAt: input.createdAt,
            updatedAt: input.createdAt,
          },
        },
        orderItems: {
          create: input.items.map((item) => ({
            productId: item.productId,
            productType: item.productType,
            quantity: 1,
            unitPrice: item.amount,
            totalAmount: item.amount,
            subscriptionDurationDays: item.productType === ProductType.SUBSCRIPTION ? 30 : null,
            status: item.status,
            completedAt: item.status === OrderItemStatus.COMPLETED ? input.createdAt : null,
            nextRetryAt: item.status === OrderItemStatus.RETRY_PENDING ? new Date(input.createdAt.getTime() + 60_000) : null,
            processingToken: item.status === OrderItemStatus.PROCESSING ? randomUUID() : null,
            processingExpiresAt: item.status === OrderItemStatus.PROCESSING ? new Date(input.createdAt.getTime() + 60_000) : null,
            createdAt: input.createdAt,
            updatedAt: input.createdAt,
          })),
        },
      },
    });
    return orderId;
  }

  it('returns zeros and filled days when the selected range has no rows', async () => {
    const overview = await service.getOverview({ from: '2024-01-01', to: '2024-01-04' });
    expect(overview.summary.totalRevenue).toEqual({ value: '0', previousValue: '0', changePercentage: 0 });
    expect(overview.summary.totalOrders.value).toBe(0);
    expect(overview.orderTrend).toEqual([
      { date: '2024-01-01', total: 0, completed: 0, failed: 0 },
      { date: '2024-01-02', total: 0, completed: 0, failed: 0 },
      { date: '2024-01-03', total: 0, completed: 0, failed: 0 },
    ]);
    expect(overview.itemTypeDistribution.totalItems).toBe(0);
    expect(overview.itemTypeDistribution.items.map((item) => item.type)).toEqual(['DIGITAL', 'SUBSCRIPTION', 'PHYSICAL']);
    expect(overview.fulfillmentStats).toHaveLength(3);
    expect(overview.recentOrders).toEqual([]);
    expect(typeof overview.summary.totalRevenue.value).toBe('string');
  });

  it('aggregates revenue, statuses, mixed items, fulfillment, timezone boundaries and recent orders', async () => {
    await createOrder({
      createdAt: new Date('2025-06-10T10:00:00.000Z'),
      status: OrderStatus.COMPLETED,
      amount: 1000n,
      paymentStatus: PaymentStatus.SUCCEEDED,
      paidAt: new Date('2025-06-10T11:00:00.000Z'),
      items: [{ productId: digitalId, productType: ProductType.DIGITAL, status: OrderItemStatus.COMPLETED, amount: 1000n }],
    });
    await createOrder({
      createdAt: new Date('2025-06-11T10:00:00.000Z'),
      status: OrderStatus.FAILED,
      amount: 2000n,
      paymentStatus: PaymentStatus.FAILED,
      items: [{ productId: subscriptionId, productType: ProductType.SUBSCRIPTION, status: OrderItemStatus.FAILED, amount: 2000n }],
    });
    await createOrder({
      createdAt: new Date('2025-06-11T12:00:00.000Z'),
      status: OrderStatus.CANCELLED,
      amount: 3000n,
      paymentStatus: PaymentStatus.PENDING,
      items: [{ productId: physicalId, productType: ProductType.PHYSICAL, status: OrderItemStatus.CANCELLED, amount: 3000n }],
    });
    await createOrder({
      createdAt: new Date('2025-06-12T08:00:00.000Z'),
      status: OrderStatus.PARTIALLY_FAILED,
      amount: 6000n,
      paymentStatus: PaymentStatus.SUCCEEDED,
      paidAt: new Date('2025-06-12T08:30:00.000Z'),
      items: [
        { productId: digitalId, productType: ProductType.DIGITAL, status: OrderItemStatus.COMPLETED, amount: 1000n },
        { productId: physicalId, productType: ProductType.PHYSICAL, status: OrderItemStatus.FAILED, amount: 3000n },
        { productId: subscriptionId, productType: ProductType.SUBSCRIPTION, status: OrderItemStatus.RETRY_PENDING, amount: 2000n },
      ],
    });
    await createOrder({
      createdAt: new Date('2025-06-08T10:00:00.000Z'),
      status: OrderStatus.COMPLETED,
      amount: 4000n,
      paymentStatus: PaymentStatus.SUCCEEDED,
      paidAt: new Date('2025-06-08T10:15:00.000Z'),
      items: [{ productId: digitalId, productType: ProductType.DIGITAL, status: OrderItemStatus.COMPLETED, amount: 4000n }],
    });
    // 2025-06-09 20:30 UTC is 2025-06-10 00:00 Asia/Tehran, so this belongs to the current range.
    const boundaryId = await createOrder({
      createdAt: new Date('2025-06-09T20:30:00.000Z'),
      status: OrderStatus.COMPLETED,
      amount: 1500n,
      paymentStatus: PaymentStatus.SUCCEEDED,
      paidAt: new Date('2025-06-09T20:30:00.000Z'),
      items: [{ productId: digitalId, productType: ProductType.DIGITAL, status: OrderItemStatus.PROCESSING, amount: 1500n }],
    });
    // One millisecond earlier is still 2025-06-09 in Tehran and must stay in the previous range.
    await createOrder({
      createdAt: new Date('2025-06-09T20:29:59.999Z'),
      status: OrderStatus.FAILED,
      amount: 500n,
      paymentStatus: PaymentStatus.SUCCEEDED,
      paidAt: new Date('2025-06-09T20:29:59.999Z'),
      items: [{ productId: digitalId, productType: ProductType.DIGITAL, status: OrderItemStatus.FAILED, amount: 500n }],
    });

    const overview = await service.getOverview({ from: '2025-06-10', to: '2025-06-13' });

    expect(overview.period).toEqual({
      from: '2025-06-09T20:30:00.000Z',
      to: '2025-06-12T20:30:00.000Z',
      timezone: 'Asia/Tehran',
    });
    expect(overview.summary.totalRevenue).toEqual({
      value: '8500',
      previousValue: '4500',
      changePercentage: 88.89,
    });
    expect(overview.summary.totalOrders).toEqual({ value: 5, previousValue: 2, changePercentage: 150 });
    expect(overview.summary.completedOrders).toEqual({ value: 2, previousValue: 1, changePercentage: 100 });
    expect(overview.summary.failedOrders).toEqual({ value: 1, previousValue: 1, changePercentage: 0 });
    expect(overview.orderTrend).toEqual([
      { date: '2025-06-10', total: 2, completed: 2, failed: 0 },
      { date: '2025-06-11', total: 2, completed: 0, failed: 1 },
      { date: '2025-06-12', total: 1, completed: 0, failed: 0 },
    ]);
    expect(overview.itemTypeDistribution.totalItems).toBe(7);
    expect(overview.itemTypeDistribution.items).toEqual([
      { type: 'DIGITAL', count: 3, percentage: 42.86 },
      { type: 'SUBSCRIPTION', count: 2, percentage: 28.57 },
      { type: 'PHYSICAL', count: 2, percentage: 28.57 },
    ]);
    expect(overview.fulfillmentStats.find((row) => row.type === 'DIGITAL')).toMatchObject({
      total: 3,
      completed: 2,
      processing: 1,
      completionRate: 66.67,
    });
    expect(overview.fulfillmentStats.find((row) => row.type === 'PHYSICAL')).toMatchObject({
      total: 2,
      failed: 1,
      cancelled: 1,
      completionRate: 0,
    });
    expect(overview.recentOrders[0]?.id).toBeDefined();
    expect(overview.recentOrders.map((order) => order.createdAt)).toEqual(
      overview.recentOrders.map((order) => order.createdAt).toSorted((left, right) => right.localeCompare(left)),
    );
    const mixed = overview.recentOrders.find((order) => order.itemCount === 3);
    expect(mixed?.productTypes).toEqual(['DIGITAL', 'SUBSCRIPTION', 'PHYSICAL']);
    expect(mixed?.totalAmount).toBe('6000');
    expect(overview.recentOrders.some((order) => order.id === boundaryId)).toBe(true);
    expect(overview.recentOrders.every((order) => typeof order.totalAmount === 'string')).toBe(true);
  });
});
