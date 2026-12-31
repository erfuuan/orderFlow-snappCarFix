import { Injectable, Logger, OnModuleDestroy, OnModuleInit, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { SchedulerRegistry } from '@nestjs/schedule';
import { CronJob } from 'cron';
import { isWorkerEnabled, Worker } from '../../../common/app-mode.js';
import { describeError } from '../../../common/describe-error.js';
import { PrismaService } from '../../../database/prisma.service.js';
import { RabbitmqService } from '../../rabbitmq/rabbitmq.service.js';
import { RedisService } from '../../redis/redis.service.js';
import { OutboxService } from '../../outbox/services/outbox.service.js';
import { METRICS_CRON_NAME } from './metrics.constants.js';
import { MetricsService } from './metrics.service.js';

const SNAPSHOT_TIMEOUT_MS = 5_000;

@Injectable()
export class MetricsSnapshotService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(MetricsSnapshotService.name);
  private running = false;
  private readonly collectsOutbox = isWorkerEnabled(Worker.OUTBOX);

  constructor(
    private readonly metrics: MetricsService,
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly rabbitmq: RabbitmqService,
    private readonly outbox: OutboxService,
    private readonly config: ConfigService,
    @Optional() private readonly schedulerRegistry?: SchedulerRegistry,
  ) {}

  onModuleInit(): void {
    this.refreshRuntimeGauges();
    if (!this.metrics.enabled) return;

    const intervalMs = this.config.getOrThrow<number>('metrics.snapshotIntervalMs');
    if (!this.schedulerRegistry) {
      void this.refreshSnapshot();
      return;
    }

    const seconds = Math.min(59, Math.max(1, Math.round(intervalMs / 1000)));
    const job = CronJob.from({
      cronTime: `*/${seconds} * * * * *`,
      onTick: () => this.refreshSnapshot(),
      waitForCompletion: true,
      start: true,
      name: METRICS_CRON_NAME,
      errorHandler: (error) => {
        this.metrics.markSnapshotFailure();
        this.logger.warn(`Metrics snapshot cron failed: ${describeError(error)}`);
      },
    });
    this.schedulerRegistry.addCronJob(METRICS_CRON_NAME, job);
  }

  async onModuleDestroy(): Promise<void> {
    if (this.schedulerRegistry?.doesExist('cron', METRICS_CRON_NAME)) {
      const job = this.schedulerRegistry.getCronJob(METRICS_CRON_NAME);
      await job.stop();
      this.schedulerRegistry.deleteCronJob(METRICS_CRON_NAME);
    }
  }

  async refreshSnapshot(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      this.refreshRuntimeGauges();
      if (!this.collectsOutbox) {
        this.metrics.markSnapshotSuccess();
        return;
      }
      const stats = await withTimeout(this.outbox.collectStats(), SNAPSHOT_TIMEOUT_MS);
      this.metrics.setOutboxSnapshot({
        pending: stats.pending,
        processing: stats.processing,
        failed: stats.failed,
        published: stats.published,
        oldestPendingAgeSeconds: (stats.publicationLagMs ?? 0) / 1000,
      });
    } catch (error) {
      this.metrics.markSnapshotFailure();
      this.logger.warn(`Metrics snapshot refresh failed: ${describeError(error)}`);
    } finally {
      this.running = false;
    }
  }

  refreshRuntimeGauges(): void {
    const pool = this.prisma.getPoolStats();
    if (pool) this.metrics.setPostgresPool(pool);
    this.metrics.setRedisConnection(this.redis.client.status === 'ready');
    this.metrics.setRabbitConnection(this.rabbitmq.isReady());
  }
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`Metrics snapshot timed out after ${timeoutMs}ms`)), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
