import { randomUUID } from 'node:crypto';
import { Injectable, Logger, OnModuleDestroy, OnModuleInit, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { SchedulerRegistry } from '@nestjs/schedule';
import { CronJob } from 'cron';
import { describeError } from '../../common/describe-error.js';
import { readFulfillmentSettings, type FulfillmentSettings } from './fulfillment.config.js';
import { FULFILLMENT_RECOVERY_CRON_NAME } from './fulfillment.constants.js';
import { FulfillmentService } from './fulfillment.service.js';
import { MetricsService } from '../../infrastructure/observe/metrics/metrics.service.js';
import { SPAN_RECOVERY_FULFILLMENT } from '../../infrastructure/observe/tracing/tracing.constants.js';
import { setWorkerRole, withSpan } from '../../infrastructure/observe/tracing/tracing.service.js';

@Injectable()
export class FulfillmentRecoveryService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(FulfillmentRecoveryService.name);
  private readonly settings: FulfillmentSettings;
  private readonly workerId = randomUUID();
  private running = false;
  private shuttingDown = false;
  private readonly inFlight = new Set<Promise<void>>();

  constructor(
    private readonly fulfillment: FulfillmentService,
    private readonly schedulerRegistry: SchedulerRegistry,
    config: ConfigService,
    @Optional() private readonly metrics?: MetricsService,
  ) {
    this.settings = readFulfillmentSettings(config);
  }

  onModuleInit(): void {
    if (this.schedulerRegistry.doesExist('cron', FULFILLMENT_RECOVERY_CRON_NAME)) {
      throw new Error('Fulfillment recovery is already registered');
    }
    const job = CronJob.from({
      cronTime: this.settings.recoveryCronExpression,
      onTick: () => this.recoverFulfillment(),
      waitForCompletion: true,
      start: true,
      name: FULFILLMENT_RECOVERY_CRON_NAME,
      errorHandler: (error) => {
        this.logger.error({
          msg: 'Fulfillment recovery cron failed',
          context: FulfillmentRecoveryService.name,
          workerId: this.workerId,
          errorCode: 'CRON_FAILED',
          err: describeError(error),
        });
      },
    });
    this.schedulerRegistry.addCronJob(FULFILLMENT_RECOVERY_CRON_NAME, job);
    this.logger.log({
      msg: 'Fulfillment recovery started',
      context: FulfillmentRecoveryService.name,
      workerId: this.workerId,
    });
  }

  async recoverFulfillment(): Promise<void> {
    if (this.shuttingDown || this.running) return;
    this.running = true;
    let execution!: Promise<void>;
    execution = this.processBatch().finally(() => {
      this.running = false;
      this.inFlight.delete(execution);
    });
    this.inFlight.add(execution);
    await execution;
  }

  async onModuleDestroy(): Promise<void> {
    this.shuttingDown = true;
    if (this.schedulerRegistry.doesExist('cron', FULFILLMENT_RECOVERY_CRON_NAME)) {
      const job = this.schedulerRegistry.getCronJob(FULFILLMENT_RECOVERY_CRON_NAME);
      await job.stop();
      this.schedulerRegistry.deleteCronJob(FULFILLMENT_RECOVERY_CRON_NAME);
    }

    const finished = Promise.allSettled(this.inFlight);
    let timer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        finished,
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, this.settings.shutdownTimeoutMs);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  private async processBatch(): Promise<void> {
    const started = Date.now();
    try {
      const candidates = await this.fulfillment.listRecoverableFulfillmentItems(this.settings.recoveryBatchSize);
      if (candidates.length === 0) {
        this.metrics?.recordRecoveryRun('fulfillment', 'success', Math.max(0, (Date.now() - started) / 1000));
        return;
      }

      await withSpan(SPAN_RECOVERY_FULFILLMENT, async (span) => {
        setWorkerRole('recovery');
        span.setAttributes({
          'recovery.type': 'fulfillment',
          'recovery.item_count': candidates.length,
        });
        await this.recoverCandidates(candidates);
        span.setAttribute('recovery.outcome', 'completed');
      });
      this.metrics?.recordRecoveryRun('fulfillment', 'success', Math.max(0, (Date.now() - started) / 1000));
    } catch (error) {
      this.metrics?.recordRecoveryRun('fulfillment', 'failure', Math.max(0, (Date.now() - started) / 1000));
      this.logger.error({
        msg: 'Fulfillment recovery batch failed',
        context: FulfillmentRecoveryService.name,
        workerId: this.workerId,
        errorCode: 'RECOVERY_FAILED',
        err: describeError(error),
      });
    }
  }

  private async recoverCandidates(
    candidates: Awaited<ReturnType<FulfillmentService['listRecoverableFulfillmentItems']>>,
  ): Promise<void> {
      this.logger.warn({
        msg: 'Recovering fulfillment items',
        context: FulfillmentRecoveryService.name,
        workerId: this.workerId,
        batchSize: candidates.length,
      });

      for (let index = 0; index < candidates.length && !this.shuttingDown; index += this.settings.recoveryConcurrency) {
        const wave = candidates.slice(index, index + this.settings.recoveryConcurrency);
        await Promise.all(
          wave.map(async (candidate) => {
            if (candidate.kind === 'expired') {
              const result = await this.fulfillment.recoverExpiredFulfillmentItem(
                candidate.orderId,
                candidate.orderItemId,
                candidate.orderId,
              );
              if (result === 'recovered') {
                this.metrics?.recordExpiredLease('fulfillment');
                this.metrics?.recordRecoveryItem('fulfillment_expired', 'recovered');
                this.logger.warn({
                  msg: 'Expired fulfillment lease recovered',
                  context: FulfillmentRecoveryService.name,
                  workerId: this.workerId,
                  orderId: candidate.orderId,
                  orderItemId: candidate.orderItemId,
                  productType: candidate.productType,
                });
              }
              return;
            }
            if (candidate.kind === 'pending') {
              const result = await this.fulfillment.recoverStalePendingFulfillmentItem(
                candidate.orderId,
                candidate.orderItemId,
                candidate.orderId,
              );
              if (result === 'recovered' || result === 'failed') {
                this.metrics?.recordRecoveryItem('fulfillment_pending', result);
                this.logger.warn({
                  msg: result === 'failed' ? 'Stale pending fulfillment recovery exhausted' : 'Stale pending fulfillment recovered',
                  context: FulfillmentRecoveryService.name,
                  workerId: this.workerId,
                  orderId: candidate.orderId,
                  orderItemId: candidate.orderItemId,
                  productType: candidate.productType,
                });
              }
              return;
            }
            const result = await this.fulfillment.dispatchDueFulfillmentRetry(
              candidate.orderId,
              candidate.orderItemId,
              candidate.orderId,
            );
            if (result === 'dispatched') {
              this.metrics?.recordRecoveryItem('fulfillment_retry', 'dispatched');
              this.metrics?.recordRetryScheduled('automatic', candidate.productType);
              this.logger.log({
                msg: 'Fulfillment retry dispatched',
                context: FulfillmentRecoveryService.name,
                workerId: this.workerId,
                orderId: candidate.orderId,
                orderItemId: candidate.orderItemId,
                productType: candidate.productType,
              });
            }
          }),
        );
      }
  }
}

