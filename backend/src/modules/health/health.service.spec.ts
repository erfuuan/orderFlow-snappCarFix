import { Logger } from '@nestjs/common';
import type { PrismaService } from '../../database/prisma.service.js';
import type { RabbitmqService } from '../../infrastructure/rabbitmq/rabbitmq.service.js';
import type { RedisService } from '../../infrastructure/redis/redis.service.js';
import { HealthService } from './health.service.js';

describe('HealthService', () => {
  const prisma = { ping: vi.fn() };
  const redis = { ping: vi.fn() };
  const rabbitmq = { isReady: vi.fn() };
  const service = new HealthService(
    prisma as unknown as PrismaService,
    redis as unknown as RedisService,
    rabbitmq as unknown as RabbitmqService,
  );

  beforeEach(() => {
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    prisma.ping.mockResolvedValue(undefined);
    redis.ping.mockResolvedValue(undefined);
    rabbitmq.isReady.mockReturnValue(true);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('reports ok when every dependency is up', async () => {
    await expect(service.checkReadiness()).resolves.toEqual({
      status: 'ok',
      checks: { postgres: 'up', redis: 'up', rabbitmq: 'up' },
    });
  });

  it('reports failures without leaking details', async () => {
    prisma.ping.mockRejectedValue(new Error('password authentication failed for user "admin"'));
    rabbitmq.isReady.mockReturnValue(false);
    await expect(service.checkReadiness()).resolves.toEqual({
      status: 'error',
      checks: { postgres: 'down', redis: 'up', rabbitmq: 'down' },
    });
  });

  it('treats a hanging dependency as down', async () => {
    vi.useFakeTimers();
    redis.ping.mockReturnValue(new Promise(() => undefined));
    const report = service.checkReadiness();
    await vi.advanceTimersByTimeAsync(2000);
    await expect(report).resolves.toMatchObject({ status: 'error', checks: { redis: 'down' } });
  });
});
