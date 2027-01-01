import { Injectable, Logger, OnModuleDestroy, OnModuleInit, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { BatchLifecycle } from '../../common/batch-lifecycle.js';
import { elapsedSeconds } from '../../common/time.js';
import { SchedulerRegistry } from '@nestjs/schedule';
import { CronJob } from 'cron';
import { describeError } from '../../common/describe-error.js';
import { readPaymentSettings, type PaymentSettings } from './payment.config.js';
import { PAYMENT_RECOVERY_CRON_NAME } from './payment.constants.js';
import { PaymentWorkerService } from './payment-worker.service.js';
import { PaymentsService } from './payments.service.js';
import { MetricsService } from '../../infrastructure/observe/metrics/metrics.service.js';
import { SPAN_RECOVERY_PAYMENT } from '../../infrastructure/observe/tracing/tracing.constants.js';
import { setWorkerRole, withSpan } from '../../infrastructure/observe/tracing/tracing.service.js';

@Injectable()
export class PaymentRecoveryService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(PaymentRecoveryService.name);
  private readonly settings: PaymentSettings;
  private readonly lifecycle = new BatchLifecycle();

  constructor(
    private readonly payments: PaymentsService,
    private readonly worker: PaymentWorkerService,
    private readonly schedulerRegistry: SchedulerRegistry,
    config: ConfigService,
    @Optional() private readonly metrics?: MetricsService,
  ) {
    this.settings = readPaymentSettings(config);
  }

  onModuleInit(): void {
    if (this.schedulerRegistry.doesExist('cron', PAYMENT_RECOVERY_CRON_NAME)) {
      throw new Error('Payment recovery is already registered');
    }
    const job = CronJob.from({
      cronTime: this.settings.recoveryCronExpression,
      onTick: () => this.recoverPayments(),
      waitForCompletion: true,
      start: true,
      name: PAYMENT_RECOVERY_CRON_NAME,
      errorHandler: (error) => {
        this.logger.error({
          msg: 'Payment recovery cron failed',
          context: PaymentRecoveryService.name,
          workerId: this.worker.workerId,
          errorCode: 'CRON_FAILED',
          err: describeError(error),
        });
      },
    });
    this.schedulerRegistry.addCronJob(PAYMENT_RECOVERY_CRON_NAME, job);
    this.logger.log({
      msg: 'Payment recovery started',
      context: PaymentRecoveryService.name,
      workerId: this.worker.workerId,
    });
  }

  async recoverPayments(): Promise<void> {
    await this.lifecycle.run(() => this.processBatch());
  }

  async onModuleDestroy(): Promise<void> {
    this.lifecycle.beginShutdown();
    this.worker.stopAcceptingWork();
    if (this.schedulerRegistry.doesExist('cron', PAYMENT_RECOVERY_CRON_NAME)) {
      const job = this.schedulerRegistry.getCronJob(PAYMENT_RECOVERY_CRON_NAME);
      await job.stop();
      this.schedulerRegistry.deleteCronJob(PAYMENT_RECOVERY_CRON_NAME);
    }

    await this.lifecycle.waitForShutdown(this.settings.shutdownTimeoutMs);
  }

  private async processBatch(): Promise<void> {
    const started = Date.now();
    try {
      let processed = 0;
      while (processed < this.settings.recoveryBatchSize && !this.lifecycle.isShuttingDown) {
        const waveSize = Math.min(this.settings.recoveryConcurrency, this.settings.recoveryBatchSize - processed);
        const claimed = await this.payments.claimRecoverable(
          waveSize,
          this.settings.processingLeaseMs,
          this.settings.reconciliationMaxAttempts,
        );
        if (claimed.length === 0) break;

        this.logger.warn({
          msg: 'Claimed recoverable payments',
          context: PaymentRecoveryService.name,
          workerId: this.worker.workerId,
          batchSize: claimed.length,
        });

        await withSpan(SPAN_RECOVERY_PAYMENT, async (span) => {
          setWorkerRole('recovery');
          span.setAttributes({
            'recovery.type': 'payment',
            'recovery.item_count': claimed.length,
            'recovery.outcome': 'reconcile',
          });
          await Promise.all(claimed.map((payment) => this.worker.reconcileClaimed(payment, payment.orderId)));
        });
        processed += claimed.length;
        this.metrics?.recordRecoveryItem('payment', 'reconciled', claimed.length);
      }

      const remaining = this.settings.recoveryBatchSize - processed;
      if (remaining > 0 && !this.lifecycle.isShuttingDown) {
        const stale = await this.payments.claimStalePending(remaining, this.settings.processingLeaseMs);
        if (stale.length > 0) {
          this.logger.warn({
            msg: 'Recovering stale pending payments',
            context: PaymentRecoveryService.name,
            workerId: this.worker.workerId,
            batchSize: stale.length,
          });
          let recovered = 0;
          await withSpan(SPAN_RECOVERY_PAYMENT, async (span) => {
            setWorkerRole('recovery');
            span.setAttributes({
              'recovery.type': 'payment_pending',
              'recovery.item_count': stale.length,
              'recovery.outcome': 'recovered',
            });
            for (let index = 0; index < stale.length && !this.lifecycle.isShuttingDown; index += this.settings.recoveryConcurrency) {
              const wave = stale.slice(index, index + this.settings.recoveryConcurrency);
              await Promise.all(wave.map((payment) => this.worker.processPendingRecovery(payment.paymentId, payment.orderId)));
              recovered += wave.length;
            }
          });
          if (recovered > 0) this.metrics?.recordRecoveryItem('payment_pending', 'recovered', recovered);
        }
      }
      this.metrics?.recordRecoveryRun('payment', 'success', elapsedSeconds(started));
    } catch (error) {
      this.metrics?.recordRecoveryRun('payment', 'failure', elapsedSeconds(started));
      this.logger.error({
        msg: 'Payment recovery batch failed',
        context: PaymentRecoveryService.name,
        workerId: this.worker.workerId,
        errorCode: 'RECOVERY_FAILED',
        err: describeError(error),
      });
    }
  }
}
