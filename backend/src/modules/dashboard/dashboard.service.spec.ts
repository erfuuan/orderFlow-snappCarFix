import { BadRequestException, Logger } from '@nestjs/common';
import type { PrismaService } from '../../database/prisma.service.js';
import type { RedisService } from '../../infrastructure/redis/redis.service.js';
import {
  calculateChangePercentage,
  DashboardService,
  randomCacheTtlSeconds,
  resolveDashboardRange,
} from './dashboard.service.js';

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
    recordRedis: async <T>(_operation: string, run: () => Promise<T>) => run(),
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

  it('aggregates once when simultaneous cache misses share a Redis lock', async () => {
    const store = new Map<string, string>();
    let held = false;
    redis.client.get.mockImplementation(async (key: string) => store.get(key) ?? null);
    redis.client.set.mockImplementation(async (key: string, value: string) => {
      store.set(key, value);
      return 'OK';
    });
    redis.createLock.mockImplementation(() => ({
      acquire: vi.fn(async () => {
        if (held) throw new Error('lock held');
        held = true;
        return { id: 'lock' };
      }),
      release: vi.fn(async () => {
        held = false;
        return true;
      }),
    }));
    prisma.$transaction.mockImplementation(async () => {
      await new Promise((resolve) => setTimeout(resolve, 80));
      return overview;
    });

    const results = await Promise.all(Array.from({ length: 8 }, () => service.getOverview({ period: '7d' })));
    expect(results.every((result) => result.generatedAt === overview.generatedAt)).toBe(true);
    expect(prisma.$transaction).toHaveBeenCalledOnce();
  });
});
