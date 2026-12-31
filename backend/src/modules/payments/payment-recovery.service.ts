import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { SchedulerRegistry } from '@nestjs/schedule';
import { CronJob } from 'cron';
import { describeError } from '../../common/describe-error.js';
import { readPaymentSettings, type PaymentSettings } from './payment.config.js';
import { PAYMENT_RECOVERY_CRON_NAME } from './payment.constants.js';
import { PaymentWorkerService } from './payment-worker.service.js';
import { PaymentsService } from './payments.service.js';

@Injectable()
export class PaymentRecoveryService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(PaymentRecoveryService.name);
  private readonly settings: PaymentSettings;
  private running = false;
  private shuttingDown = false;
  private readonly inFlight = new Set<Promise<void>>();

  constructor(
    private readonly payments: PaymentsService,
    private readonly worker: PaymentWorkerService,
    private readonly schedulerRegistry: SchedulerRegistry,
    config: ConfigService,
  ) {
    this.settings = readPaymentSettings(config);
  }

  onModuleInit(): void {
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
    this.worker.stopAcceptingWork();
    if (this.schedulerRegistry.doesExist('cron', PAYMENT_RECOVERY_CRON_NAME)) {
      const job = this.schedulerRegistry.getCronJob(PAYMENT_RECOVERY_CRON_NAME);
      await job.stop();
      this.schedulerRegistry.deleteCronJob(PAYMENT_RECOVERY_CRON_NAME);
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
    try {
      let processed = 0;
      while (processed < this.settings.recoveryBatchSize && !this.shuttingDown) {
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

        await Promise.all(
          claimed.map((payment) => this.worker.reconcileClaimed(payment, payment.orderId)),
        );
        processed += claimed.length;
      }

      const remaining = this.settings.recoveryBatchSize - processed;
      if (remaining > 0 && !this.shuttingDown) {
        const stale = await this.payments.claimStalePending(remaining, this.settings.processingLeaseMs);
        if (stale.length > 0) {
          this.logger.warn({
            msg: 'Recovering stale pending payments',
            context: PaymentRecoveryService.name,
            workerId: this.worker.workerId,
            batchSize: stale.length,
          });
          await Promise.all(stale.map((payment) => this.worker.processPendingRecovery(payment.paymentId, payment.orderId)));
        }
      }
    } catch (error) {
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
