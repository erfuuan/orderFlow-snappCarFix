import { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { RedisService } from './redis.service.js';

describe('RedisService', () => {
  let service: RedisService;

  beforeEach(() => {
    vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    service = new RedisService({
      getOrThrow: (key: string) =>
        ({ 'redis.host': 'localhost', 'redis.port': 6379, 'redis.password': 'secret', 'redis.db': 0 })[key],
    } as ConfigService);
  });

  afterEach(() => service.onApplicationShutdown());

  it('creates short-lived locks only', () => {
    expect(service.createLock('key', 5000)).toBeDefined();
    expect(() => service.createLock('key', 0)).toThrow(RangeError);
    expect(() => service.createLock('key', 60_001)).toThrow(RangeError);
  });

  it('enforces the rate limit', async () => {
    const evaluate = vi.spyOn(service.client, 'eval').mockResolvedValueOnce(2).mockResolvedValueOnce(3);
    await expect(service.consumeRateLimit('key', 2, 1000)).resolves.toBe(true);
    await expect(service.consumeRateLimit('key', 2, 1000)).resolves.toBe(false);
    expect(evaluate).toHaveBeenCalledWith(expect.any(String), 1, 'ratelimit:key', 1000);
  });

  it('shuts down cleanly when never connected', async () => {
    const quit = vi.spyOn(service.client, 'quit');
    await service.onApplicationShutdown();
    expect(quit).not.toHaveBeenCalled();
  });
});
