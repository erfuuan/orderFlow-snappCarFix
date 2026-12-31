import { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { PrismaService } from '../../../database/prisma.service.js';
import type { OutboxService } from '../../outbox/services/outbox.service.js';
import type { RabbitmqService } from '../../rabbitmq/rabbitmq.service.js';
import type { RedisService } from '../../redis/redis.service.js';
import { MetricsSnapshotService } from './metrics-snapshot.service.js';
import type { MetricsService } from './metrics.service.js';

describe('MetricsSnapshotService', () => {
  const originalArgv = process.argv;

  beforeAll(() => {
    process.argv = ['node', 'main.js', '--all'];
  });

  afterAll(() => {
    process.argv = originalArgv;
  });

  const metrics = {
    enabled: true,
    setPostgresPool: vi.fn(),
    setRedisConnection: vi.fn(),
    setRabbitConnection: vi.fn(),
    setOutboxSnapshot: vi.fn(),
    markSnapshotFailure: vi.fn(),
    markSnapshotSuccess: vi.fn(),
  };
  const prisma = {
    getPoolStats: vi.fn().mockReturnValue({ connections: 2, idle: 1, waiting: 0, max: 10, active: 1 }),
  };
  const redis = { client: { status: 'ready' } };
  const rabbitmq = { isReady: vi.fn().mockReturnValue(true) };
  const outbox = { collectStats: vi.fn() };
  const config = { getOrThrow: vi.fn().mockReturnValue(15_000) };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => vi.restoreAllMocks());

  function createService() {
    return new MetricsSnapshotService(
      metrics as unknown as MetricsService,
      prisma as unknown as PrismaService,
      redis as unknown as RedisService,
      rabbitmq as unknown as RabbitmqService,
      outbox as unknown as OutboxService,
      config as unknown as ConfigService,
    );
  }

  it('updates runtime gauges from actual pool statistics', () => {
    createService().refreshRuntimeGauges();
    expect(metrics.setPostgresPool).toHaveBeenCalledWith({
      connections: 2,
      idle: 1,
      waiting: 0,
      max: 10,
      active: 1,
    });
  });

  it('does not zero outbox gauges when the database snapshot fails', async () => {
    outbox.collectStats.mockRejectedValue(new Error('postgres unavailable'));
    const service = createService();
    // Force collector behaviour used by outbox/all processes.
    (service as unknown as { collectsOutbox: boolean }).collectsOutbox = true;
    await service.refreshSnapshot();
    expect(metrics.markSnapshotFailure).toHaveBeenCalled();
    expect(metrics.setOutboxSnapshot).not.toHaveBeenCalled();
  });
});
