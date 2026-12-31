import { randomUUID } from 'node:crypto';
import { Injectable, Logger, OnModuleDestroy, OnModuleInit, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { SchedulerRegistry } from '@nestjs/schedule';
import { CronJob } from 'cron';
import { describeError } from '../../../common/describe-error.js';
import { RabbitmqPublishError } from '../../rabbitmq/rabbitmq.errors.js';
import { RabbitmqProducer } from '../../rabbitmq/rabbitmq.producer.js';
import { readOutboxSettings, type OutboxSettings } from '../outbox.config.js';
import {
  ORDERFLOW_EVENTS_EXCHANGE,
  OUTBOX_LAST_ERROR_MAX_LENGTH,
  OUTBOX_PUBLISHER_CRON_NAME,
} from '../outbox.constants.js';
import { buildOutboxEnvelope, PermanentOutboxError, routingKeyForEventType } from '../outbox-message.js';
import { calculateRetryDelayMs, sanitizeOutboxError } from '../outbox.retry.js';
import { OutboxService, type ClaimedOutboxEvent } from './outbox.service.js';
import { MetricsService } from '../../observe/metrics/metrics.service.js';
import { ROOT_CONTEXT, SpanKind } from '@opentelemetry/api';
import { contextFromDurableTrace, readTraceContextFromPayload } from '../../observe/tracing/trace-context.js';
import { setWorkerRole, withContext, withSpan } from '../../observe/tracing/tracing.service.js';
import { SPAN_OUTBOX_PUBLISH, SPAN_RECOVERY_OUTBOX } from '../../observe/tracing/tracing.constants.js';

type OutboxMetrics = {
  publicationSuccess: number;
  publicationFailure: number;
  retryCount: number;
  expiredLeaseRecovery: number;
  ownershipLoss: number;
  lastPublicationLatencyMs: number | null;
};

@Injectable()
export class OutboxPublisherService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(OutboxPublisherService.name);
  private readonly workerId = randomUUID();
  private readonly settings: OutboxSettings;
  private readonly inFlight = new Set<Promise<void>>();
  private readonly metrics: OutboxMetrics = {
    publicationSuccess: 0,
    publicationFailure: 0,
    retryCount: 0,
    expiredLeaseRecovery: 0,
    ownershipLoss: 0,
    lastPublicationLatencyMs: null,
  };
  private running = false;
  private shuttingDown = false;

  constructor(
    private readonly outbox: OutboxService,
    private readonly producer: RabbitmqProducer,
    private readonly schedulerRegistry: SchedulerRegistry,
    config: ConfigService,
    @Optional() private readonly metricsService?: MetricsService,
  ) {
    this.settings = readOutboxSettings(config);
  }

  onModuleInit(): void {
    if (this.schedulerRegistry.doesExist('cron', OUTBOX_PUBLISHER_CRON_NAME)) {
      throw new Error('Outbox publisher is already registered');
    }
    const job = CronJob.from({
      cronTime: this.settings.cronExpression,
      onTick: () => this.publishPendingEvents(),
      waitForCompletion: true,
      start: true,
      name: OUTBOX_PUBLISHER_CRON_NAME,
      errorHandler: (error) => {
        this.logger.error({
          msg: 'Outbox cron execution failed',
          context: OutboxPublisherService.name,
          workerId: this.workerId,
          errorCode: 'CRON_FAILED',
          err: describeError(error),
        });
      },
    });
    this.schedulerRegistry.addCronJob(OUTBOX_PUBLISHER_CRON_NAME, job);
    this.logger.log({
      msg: 'Outbox publisher started',
      context: OutboxPublisherService.name,
      workerId: this.workerId,
      batchSize: this.settings.batchSize,
    });
  }

  async publishPendingEvents(): Promise<void> {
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

  getMetrics(): OutboxMetrics & { workerId: string } {
    return { workerId: this.workerId, ...this.metrics };
  }

  async onModuleDestroy(): Promise<void> {
    this.shuttingDown = true;
    if (this.schedulerRegistry.doesExist('cron', OUTBOX_PUBLISHER_CRON_NAME)) {
      const job = this.schedulerRegistry.getCronJob(OUTBOX_PUBLISHER_CRON_NAME);
      await job.stop();
      this.schedulerRegistry.deleteCronJob(OUTBOX_PUBLISHER_CRON_NAME);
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

    this.logger.log({
      msg: 'Outbox publisher stopped',
      context: OutboxPublisherService.name,
      workerId: this.workerId,
      publicationSuccess: this.metrics.publicationSuccess,
      publicationFailure: this.metrics.publicationFailure,
      retryCount: this.metrics.retryCount,
      expiredLeaseRecovery: this.metrics.expiredLeaseRecovery,
      ownershipLoss: this.metrics.ownershipLoss,
    });
  }

  private async processBatch(): Promise<void> {
    try {
      if (!this.producer.isReady()) return;

      const recovered = await this.outbox.recoverExpiredLeases(this.settings.batchSize, this.settings.maxAttempts);
      if (recovered.length > 0) {
        this.metrics.expiredLeaseRecovery += recovered.length;
        this.metricsService?.recordExpiredLease('outbox');
        await withSpan(SPAN_RECOVERY_OUTBOX, async (span) => {
          setWorkerRole('outbox');
          span.setAttributes({
            'recovery.type': 'outbox',
            'recovery.expired_leases': recovered.length,
            'recovery.outcome': 'recovered',
          });
        });
        this.logger.warn({
          msg: 'Recovered expired outbox leases',
          context: OutboxPublisherService.name,
          workerId: this.workerId,
          batchSize: recovered.length,
        });
      }

      let processed = 0;
      while (processed < this.settings.batchSize && !this.shuttingDown && this.producer.isReady()) {
        const waveSize = Math.min(this.settings.publishConcurrency, this.settings.batchSize - processed);
        const claimed = await this.outbox.claimEligible(
          waveSize,
          this.settings.maxAttempts,
          this.settings.leaseDurationMs,
        );
        if (claimed.length === 0) break;
        this.metricsService?.recordOutboxClaimed(claimed.length);

        this.logger.log({
          msg: 'Claimed outbox events',
          context: OutboxPublisherService.name,
          workerId: this.workerId,
          batchSize: claimed.length,
        });

        this.metricsService?.setOutboxActiveJobs(claimed.length);
        try {
          await Promise.all(claimed.map((event) => this.publishClaimed(event)));
        } finally {
          this.metricsService?.setOutboxActiveJobs(0);
        }
        processed += claimed.length;
      }

      if (processed > 0) {
        const stats = await this.outbox.collectStats();
        this.logger.debug({
          msg: 'Outbox operational snapshot',
          context: OutboxPublisherService.name,
          workerId: this.workerId,
          pending: stats.pending,
          processing: stats.processing,
          failed: stats.failed,
          oldestEligiblePendingAgeMs: stats.oldestEligiblePendingAgeMs,
          publicationLagMs: stats.publicationLagMs,
          publicationLatencyMs: this.metrics.lastPublicationLatencyMs,
          publicationSuccess: this.metrics.publicationSuccess,
          publicationFailure: this.metrics.publicationFailure,
          retryCount: this.metrics.retryCount,
        });
      }
    } catch (error) {
      this.logger.error({
        msg: 'Outbox batch failed',
        context: OutboxPublisherService.name,
        workerId: this.workerId,
        errorCode: 'BATCH_FAILED',
        err: describeError(error),
      });
    }
  }

  private async publishClaimed(event: ClaimedOutboxEvent): Promise<void> {
    const persisted = readTraceContextFromPayload(event.payload);
    const parent = contextFromDurableTrace(persisted) ?? ROOT_CONTEXT;
    await withContext(parent, () =>
      withSpan(
        SPAN_OUTBOX_PUBLISH,
        async (span) => {
          setWorkerRole('outbox');
          span.setAttributes({
            'outbox.event_type': event.eventType,
            'outbox.attempt': event.attempts,
          });
          const orderId = this.correlationId(event);
          if (orderId) span.setAttribute('order.id', orderId);
          await this.publishClaimedInSpan(event, span);
        },
        { kind: SpanKind.PRODUCER },
      ),
    );
  }

  private async publishClaimedInSpan(
    event: ClaimedOutboxEvent,
    span: { setAttribute: (key: string, value: string | number) => void },
  ): Promise<void> {
    const started = Date.now();
    const correlationId = this.correlationId(event);
    try {
      if (!(await this.outbox.hasValidOwnership(event.id, event.processingToken))) {
        this.metrics.ownershipLoss += 1;
        this.logger.warn({
          msg: 'Outbox ownership lost before publication',
          context: OutboxPublisherService.name,
          workerId: this.workerId,
          eventId: event.id,
          eventType: event.eventType,
          correlationId,
          attempts: event.attempts,
          errorCode: 'OWNERSHIP_LOST',
        });
        span.setAttribute('outbox.outcome', 'ownership_lost');
        return;
      }

      const envelope = buildOutboxEnvelope(event);
      const routingKey = routingKeyForEventType(event.eventType);
      await this.producer.publish(ORDERFLOW_EVENTS_EXCHANGE, routingKey, envelope, {
        persistent: true,
        mandatory: true,
        contentType: 'application/json',
        messageId: event.id,
        correlationId: envelope.correlationId,
        type: event.eventType,
      });

      const updated = await this.outbox.markPublished(event.id, event.processingToken);
      const durationMs = Date.now() - started;
      if (!updated) {
        this.metrics.ownershipLoss += 1;
        this.logger.warn({
          msg: 'Outbox publication confirmed but ownership was lost before the database update',
          context: OutboxPublisherService.name,
          workerId: this.workerId,
          eventId: event.id,
          eventType: event.eventType,
          correlationId: envelope.correlationId,
          attempts: event.attempts,
          routingKey,
          durationMs,
          errorCode: 'AMBIGUOUS_PUBLICATION',
        });
        span.setAttribute('outbox.outcome', 'ambiguous');
        return;
      }

      span.setAttribute('outbox.outcome', 'published');
      this.metrics.publicationSuccess += 1;
      this.metrics.lastPublicationLatencyMs = durationMs;
      this.metricsService?.recordOutboxPublish(
        'confirmed',
        durationMs / 1000,
        Math.max(0, (Date.now() - event.createdAt.getTime()) / 1000),
      );
      this.logger.log({
        msg: 'Published outbox event',
        context: OutboxPublisherService.name,
        workerId: this.workerId,
        eventId: event.id,
        eventType: event.eventType,
        correlationId: envelope.correlationId,
        attempts: event.attempts,
        routingKey,
        durationMs,
      });
    } catch (error) {
      span.setAttribute('outbox.outcome', 'failure');
      await this.handlePublishFailure(event, error, Date.now() - started);
    }
  }

  private async handlePublishFailure(event: ClaimedOutboxEvent, error: unknown, durationMs: number): Promise<void> {
    this.metrics.publicationFailure += 1;
    this.metricsService?.recordOutboxPublish('failure', durationMs / 1000);
    const lastError = sanitizeOutboxError(error, OUTBOX_LAST_ERROR_MAX_LENGTH);
    const errorCode = this.errorCode(error);
    const permanent = this.isPermanent(error);
    const exhausted = event.attempts >= this.settings.maxAttempts;
    const correlationId = this.correlationId(event);

    this.logger.error({
      msg: permanent ? 'Outbox publication failed permanently' : 'Outbox publication failed',
      context: OutboxPublisherService.name,
      workerId: this.workerId,
      eventId: event.id,
      eventType: event.eventType,
      correlationId,
      attempts: event.attempts,
      durationMs,
      errorCode,
      err: lastError,
    });

    if (error instanceof RabbitmqPublishError && error.errorCode === 'TIMEOUT') {
      this.logger.warn({
        msg: 'Ambiguous outbox publication outcome after confirm timeout',
        context: OutboxPublisherService.name,
        workerId: this.workerId,
        eventId: event.id,
        eventType: event.eventType,
        correlationId,
        attempts: event.attempts,
        errorCode: 'AMBIGUOUS_PUBLICATION',
      });
    }

    try {
      if (permanent || exhausted) {
        const updated = await this.outbox.markFailed(event.id, event.processingToken, lastError);
        if (!updated) {
          this.metrics.ownershipLoss += 1;
          this.logger.warn({
            msg: 'Outbox ownership lost while marking the event failed',
            context: OutboxPublisherService.name,
            workerId: this.workerId,
            eventId: event.id,
            eventType: event.eventType,
            correlationId,
            attempts: event.attempts,
            errorCode: 'OWNERSHIP_LOST',
          });
          return;
        }
        this.logger.error({
          msg: 'Outbox event reached a terminal FAILED state',
          context: OutboxPublisherService.name,
          workerId: this.workerId,
          eventId: event.id,
          eventType: event.eventType,
          correlationId,
          attempts: event.attempts,
          errorCode: exhausted ? 'MAX_ATTEMPTS' : errorCode,
        });
        return;
      }

      const delayMs = calculateRetryDelayMs(
        event.attempts,
        this.settings.retryBaseDelayMs,
        this.settings.retryMaxDelayMs,
      );
      const updated = await this.outbox.scheduleRetry(event.id, event.processingToken, delayMs, lastError);
      if (!updated) {
        this.metrics.ownershipLoss += 1;
        this.logger.warn({
          msg: 'Outbox ownership lost while scheduling a retry',
          context: OutboxPublisherService.name,
          workerId: this.workerId,
          eventId: event.id,
          eventType: event.eventType,
          correlationId,
          attempts: event.attempts,
          errorCode: 'OWNERSHIP_LOST',
        });
        return;
      }

      this.metrics.retryCount += 1;
      this.metricsService?.recordOutboxPublish('retry', durationMs / 1000);
      this.logger.warn({
        msg: 'Scheduled outbox retry',
        context: OutboxPublisherService.name,
        workerId: this.workerId,
        eventId: event.id,
        eventType: event.eventType,
        correlationId,
        attempts: event.attempts,
        nextRetryAt: new Date(Date.now() + delayMs).toISOString(),
        errorCode,
      });
    } catch (updateError) {
      this.logger.error({
        msg: 'Ambiguous outbox publication outcome after a database update failure',
        context: OutboxPublisherService.name,
        workerId: this.workerId,
        eventId: event.id,
        eventType: event.eventType,
        correlationId,
        attempts: event.attempts,
        errorCode: 'AMBIGUOUS_PUBLICATION',
        err: describeError(updateError),
      });
    }
  }

  private isPermanent(error: unknown): boolean {
    if (error instanceof PermanentOutboxError) return true;
    if (error instanceof RabbitmqPublishError) return !error.retryable;
    return false;
  }

  private errorCode(error: unknown): string {
    if (error instanceof PermanentOutboxError) return error.errorCode;
    if (error instanceof RabbitmqPublishError) return error.errorCode;
    return 'PUBLISH_FAILED';
  }

  private correlationId(event: ClaimedOutboxEvent): string | undefined {
    if (event.payload && typeof event.payload === 'object' && !Array.isArray(event.payload)) {
      const orderId = (event.payload as Record<string, unknown>).orderId;
      return typeof orderId === 'string' ? orderId : undefined;
    }
    return undefined;
  }
}
