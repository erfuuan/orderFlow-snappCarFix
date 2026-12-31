import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../../database/prisma.service.js';
import { RabbitmqService } from '../../infrastructure/rabbitmq/rabbitmq.service.js';
import { describeError } from '../../common/describe-error.js';
import { RedisService } from '../../infrastructure/redis/redis.service.js';

const CHECK_TIMEOUT_MS = 2000;

type DependencyStatus = 'up' | 'down';

export type ReadinessReport = {
  status: 'ok' | 'error';
  checks: Record<'postgres' | 'redis' | 'rabbitmq', DependencyStatus>;
};

@Injectable()
export class HealthService {
  private readonly logger = new Logger(HealthService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly rabbitmq: RabbitmqService,
  ) {}

  async checkReadiness(): Promise<ReadinessReport> {
    const [postgres, redis, rabbitmq] = await Promise.all([
      this.check('postgres', () => this.prisma.ping()),
      this.check('redis', () => this.redis.ping()),
      this.check('rabbitmq', async () => {
        if (!this.rabbitmq.isReady()) throw new Error('connection is not ready');
      }),
    ]);
    const checks = { postgres, redis, rabbitmq };
    return { status: Object.values(checks).every((check) => check === 'up') ? 'ok' : 'error', checks };
  }

  // Failure details stay in the logs; callers only see up or down.
  private async check(name: string, probe: () => Promise<void>): Promise<DependencyStatus> {
    let timer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        probe(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('timed out')), CHECK_TIMEOUT_MS);
        }),
      ]);
      return 'up';
    } catch (error) {
      this.logger.warn(`${name} readiness check failed: ${describeError(error)}`);
      return 'down';
    } finally {
      clearTimeout(timer);
    }
  }
}
