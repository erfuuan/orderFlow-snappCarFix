import { HttpException, ServiceUnavailableException } from '@nestjs/common';
import type { Request } from 'express';
import type { RedisService } from '../../infrastructure/redis/redis.service.js';
import { SeedDataController, seedDataRateLimitKey } from './seed-data.controller.js';
import type { SeedDataService } from './seed-data.service.js';

describe('SeedDataController', () => {
  const seedData = { generate: vi.fn() };
  const redis = { consumeRateLimit: vi.fn() };
  const controller = new SeedDataController(seedData as unknown as SeedDataService, redis as unknown as RedisService);
  const request = { socket: { remoteAddress: '127.0.0.1' } } as Request;

  beforeEach(() => {
    vi.clearAllMocks();
    seedData.generate.mockResolvedValue({ requested: { customers: 1, products: 3, orders: 1 } });
    redis.consumeRateLimit.mockResolvedValue(true);
  });

  it('generates seed data after the rate limit allows the request', async () => {
    await expect(controller.create({ customers: 1, products: 3, orders: 1 }, request)).resolves.toEqual({
      requested: { customers: 1, products: 3, orders: 1 },
    });
    expect(redis.consumeRateLimit).toHaveBeenCalledWith(seedDataRateLimitKey('127.0.0.1'), 3, 60_000);
    expect(seedData.generate).toHaveBeenCalledWith({ customers: 1, products: 3, orders: 1 });
  });

  it('returns 429 when the seed-data rate limit is exceeded', async () => {
    redis.consumeRateLimit.mockResolvedValue(false);
    await expect(controller.create({}, request)).rejects.toSatisfy(
      (error: unknown) => error instanceof HttpException && error.getStatus() === 429,
    );
    expect(seedData.generate).not.toHaveBeenCalled();
  });

  it('returns 503 when Redis cannot enforce the rate limit', async () => {
    redis.consumeRateLimit.mockRejectedValue(new Error('redis down'));
    await expect(controller.create({}, request)).rejects.toBeInstanceOf(ServiceUnavailableException);
  });
});
