import { randomUUID } from 'node:crypto';
import { Injectable, Logger, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { describeError } from '../../common/describe-error.js';
import { elapsedSeconds } from '../../common/time.js';
import { PaymentStatus } from '../../database/generated/client.js';
import { RedisService } from '../../infrastructure/redis/redis.service.js';
import { calculateRetryDelayMs } from '../../infrastructure/outbox/outbox.retry.js';
import { readPaymentSettings, type PaymentSettings } from './payment.config.js';
import { PAYMENT_LOCK_KEY_PREFIX } from './payment.constants.js';
import type { PaymentRequestedEnvelope } from './payment-message.js';
import { PaymentProviderService, type PaymentResult } from './payment-provider.service.js';
import { PaymentsService, sanitizePaymentReason, type ClaimedPayment } from './payments.service.js';
import { MetricsService } from '../../infrastructure/observe/metrics/metrics.service.js';
import {
  SPAN_PAYMENT_CHARGE,
  SPAN_PAYMENT_CLAIM,
  SPAN_PAYMENT_FINALIZE,
  SPAN_PAYMENT_INQUIRY,
  SPAN_PAYMENT_PROCESS,
  SPAN_PAYMENT_RECONCILE,
} from '../../infrastructure/observe/tracing/tracing.constants.js';
import {
  recordBusinessOutcome,
  setSpanAttributes,
  setWorkerRole,
  withSpan,
} from '../../infrastructure/observe/tracing/tracing.service.js';

function setSpanPaymentAttempt(attempt: number): void {
  setSpanAttributes({ 'payment.attempt': attempt });
}

export type PaymentHandleResult =
  | { action: 'ack' }
  | { action: 'retry'; reason: string }
  | { action: 'dlq'; reason: string; errorCode: string };

@Injectable()
export class PaymentWorkerService {
  private readonly logger = new Logger(PaymentWorkerService.name);
  readonly workerId = randomUUID();
  private readonly settings: PaymentSettings;
  private acceptingWork = true;

  constructor(
    private readonly payments: PaymentsService,
    private readonly provider: PaymentProviderService,
    private readonly redis: RedisService,
    config: ConfigService,
    @Optional() private readonly metrics?: MetricsService,
  ) {
    this.settings = readPaymentSettings(config);
  }

  stopAcceptingWork(): void {
    this.acceptingWork = false;
  }

  isAcceptingWork(): boolean {
    return this.acceptingWork;
  }

  async processRequested(envelope: PaymentRequestedEnvelope): Promise<PaymentHandleResult> {
    return withSpan(SPAN_PAYMENT_PROCESS, async (span) => {
      setWorkerRole('payment');
      span.setAttributes({
        'order.id': envelope.payload.orderId,
        'payment.id': envelope.payload.paymentId,
      });
      const result = await this.processRequestedInner(envelope);
      span.setAttribute('messaging.disposition', result.action);
      if (result.action === 'retry' || result.action === 'dlq') {
        span.setAttribute('payment.outcome', result.action);
        if (result.action !== 'retry') recordBusinessOutcome(result.action);
      }
      return result;
    });
  }

  private async processRequestedInner(envelope: PaymentRequestedEnvelope): Promise<PaymentHandleResult> {
    const started = Date.now();
    const { messageId, correlationId, payload } = envelope;
    const logBase = {
      context: PaymentWorkerService.name,
      workerId: this.workerId,
      messageId,
      correlationId,
      orderId: payload.orderId,
      paymentId: payload.paymentId,
      eventType: envelope.eventType,
    };

    try {
      if (await this.payments.hasProcessedMessage(messageId)) {
        this.metrics?.recordRabbitDuplicate('payment');
        recordBusinessOutcome('duplicate', { 'payment.outcome': 'duplicate' });
        this.logger.log({ msg: 'Duplicate payment message detected', ...logBase });
        return { action: 'ack' };
      }

      const context = await this.payments.loadContext(payload.paymentId, payload.orderId);
      if (context === 'missing' || context === 'mismatch') {
        return { action: 'dlq', reason: 'Payment does not belong to the order in the message', errorCode: 'INVALID_RELATIONSHIP' };
      }
      if (
        context.payment.status === PaymentStatus.SUCCEEDED ||
        context.payment.status === PaymentStatus.FAILED ||
        context.payment.status === PaymentStatus.CANCELLED ||
        context.order.status === 'CANCELLED'
      ) {
        await this.payments.recordTerminalMessage(messageId);
        recordBusinessOutcome('already_terminal', { 'payment.outcome': 'already_terminal' });
        this.logger.log({
          msg: context.order.status === 'CANCELLED' || context.payment.status === PaymentStatus.CANCELLED
            ? 'Cancelled order payment message ignored'
            : 'Terminal payment detected',
          ...logBase,
          paymentStatus: context.payment.status,
          orderStatus: context.order.status,
        });
        return { action: 'ack' };
      }

      return await this.withPaymentLock(payload.paymentId, logBase, async () => {
        const claim = await withSpan(SPAN_PAYMENT_CLAIM, () =>
          this.payments.claimForCharge({
            paymentId: payload.paymentId,
            orderId: payload.orderId,
            messageId,
            leaseDurationMs: this.settings.processingLeaseMs,
            maxAttempts: this.settings.maxAttempts,
            correlationId,
          }),
        );

        if (claim.kind === 'already-processed') return { action: 'ack' };
        if (claim.kind === 'missing' || claim.kind === 'mismatch') {
          return { action: 'dlq', reason: 'Payment or order relationship is invalid', errorCode: 'INVALID_RELATIONSHIP' };
        }
        if (claim.kind === 'ineligible') {
          return { action: 'dlq', reason: claim.reason, errorCode: 'INELIGIBLE_ORDER' };
        }
        if (claim.kind === 'attempts-exhausted') {
          this.logger.error({
            msg: 'Payment charge attempts exhausted; payment remains unresolved',
            ...logBase,
            attempts: claim.context.payment.attempts,
            paymentStatus: claim.context.payment.status,
            errorCode: 'PAYMENT_ATTEMPTS_EXHAUSTED',
          });
          // Do not mark the payment FAILED and do not drop the unresolved row.
          return { action: 'ack' };
        }
        if (claim.kind === 'terminal') {
          await this.payments.recordTerminalMessage(messageId);
          return { action: 'ack' };
        }
        if (claim.kind === 'timeout') {
          this.logger.log({ msg: 'Payment is waiting for durable reconciliation', ...logBase, paymentStatus: 'TIMEOUT' });
          return { action: 'ack' };
        }
        if (claim.kind === 'processing') {
          recordBusinessOutcome('ownership_conflict', { 'payment.outcome': 'ownership_conflict' });
          this.logger.warn({
            msg: 'Payment ownership conflict',
            ...logBase,
            paymentStatus: 'PROCESSING',
            errorCode: 'OWNERSHIP_CONFLICT',
          });
          // A valid or expired PROCESSING lease remains recoverable from PostgreSQL.
          return { action: 'ack' };
        }

        this.logger.log({
          msg: 'Payment claimed',
          ...logBase,
          attempts: claim.claimed.attempts,
          paymentStatus: claim.claimed.status,
        });
        setSpanPaymentAttempt(claim.claimed.attempts);
        this.metrics?.recordPaymentAttempt();
        this.metrics?.incPaymentActive();
        try {
          return await this.executeCharge(claim.claimed, envelope, started);
        } finally {
          this.metrics?.decPaymentActive();
        }
      });
    } catch (error) {
      this.logger.error({
        msg: 'Payment processing failed',
        ...logBase,
        durationMs: Date.now() - started,
        errorCode: 'TRANSIENT_FAILURE',
        err: describeError(error),
      });
      return { action: 'retry', reason: sanitizePaymentReason(describeError(error)) };
    }
  }

  async processPendingRecovery(paymentId: string, orderId: string): Promise<void> {
    return withSpan(SPAN_PAYMENT_PROCESS, async (span) => {
      setWorkerRole('recovery');
      span.setAttributes({ 'order.id': orderId, 'payment.id': paymentId, 'payment.outcome': 'recovery' });
      await this.processPendingRecoveryInner(paymentId, orderId);
    });
  }

  private async processPendingRecoveryInner(paymentId: string, orderId: string): Promise<void> {
    const started = Date.now();
    const claim = await this.payments.claimForCharge({
      paymentId,
      orderId,
      leaseDurationMs: this.settings.processingLeaseMs,
      maxAttempts: this.settings.maxAttempts,
      correlationId: orderId,
    });
    if (claim.kind !== 'claimed') return;
    this.metrics?.recordPaymentAttempt();
    this.metrics?.incPaymentActive();
    try {
      const result = await this.invokeProvider(
        () => this.provider.charge(claim.claimed.reference, claim.claimed.amount),
        claim.claimed.amount,
      );
      await this.persistProviderResult({
        claimed: claim.claimed,
        result,
        correlationId: orderId,
        reconciliation: false,
        started,
      });
    } finally {
      this.metrics?.decPaymentActive();
    }
  }

  async reconcileClaimed(claimed: ClaimedPayment, correlationId: string): Promise<void> {
    return withSpan(SPAN_PAYMENT_RECONCILE, async (span) => {
      setWorkerRole('payment');
      span.setAttributes({
        'order.id': claimed.orderId,
        'payment.id': claimed.id,
        'payment.reconciliation_attempt': claimed.reconciliationAttempts,
      });
      await this.reconcileClaimedInner(claimed, correlationId);
    });
  }

  private async reconcileClaimedInner(claimed: ClaimedPayment, correlationId: string): Promise<void> {
    const started = Date.now();
    this.logger.log({
      msg: 'Payment reconciliation started',
      context: PaymentWorkerService.name,
      workerId: this.workerId,
      paymentId: claimed.id,
      orderId: claimed.orderId,
      correlationId,
      reconciliationAttempts: claimed.reconciliationAttempts,
      paymentStatus: claimed.status,
    });

    this.metrics?.incPaymentActive();
    try {
      const result = await withSpan(SPAN_PAYMENT_INQUIRY, () =>
        this.invokeProvider(() => this.provider.getPaymentStatus(claimed.reference), claimed.amount),
      );
      await this.persistProviderResult({
        claimed,
        result,
        correlationId,
        messageId: undefined,
        reconciliation: true,
        started,
      });
    } finally {
      this.metrics?.decPaymentActive();
    }
  }

  private async executeCharge(
    claimed: ClaimedPayment,
    envelope: PaymentRequestedEnvelope,
    started: number,
  ): Promise<PaymentHandleResult> {
    const result = await withSpan(SPAN_PAYMENT_CHARGE, () =>
      this.invokeProvider(() => this.provider.charge(claimed.reference, claimed.amount), claimed.amount),
    );
    const persisted = await this.persistProviderResult({
      claimed,
      result,
      correlationId: envelope.correlationId,
      messageId: envelope.messageId,
      reconciliation: false,
      started,
    });
    if (persisted === 'ownership-lost') {
      return { action: 'retry', reason: 'Payment ownership was lost before finalization' };
    }
    return { action: 'ack' };
  }

  private async persistProviderResult(input: {
    claimed: ClaimedPayment;
    result: PaymentResult;
    correlationId: string;
    messageId?: string;
    reconciliation: boolean;
    started: number;
  }): Promise<'finalized' | 'ownership-lost' | 'already-terminal'> {
    const { claimed, result, correlationId, messageId, reconciliation, started } = input;
    const logBase = {
      context: PaymentWorkerService.name,
      workerId: this.workerId,
      messageId,
      correlationId,
      orderId: claimed.orderId,
      paymentId: claimed.id,
      attempts: claimed.attempts,
      reconciliationAttempts: claimed.reconciliationAttempts,
      durationMs: Date.now() - started,
    };

    const durationSeconds = elapsedSeconds(started);
    return withSpan(SPAN_PAYMENT_FINALIZE, async (span) => {
      span.setAttributes({
        'order.id': claimed.orderId,
        'payment.id': claimed.id,
        'payment.attempt': claimed.attempts,
        'payment.outcome': result.status.toLowerCase(),
      });
      if (reconciliation) span.setAttribute('payment.reconciliation_attempt', claimed.reconciliationAttempts);
      const outcome = await this.persistProviderResultInner(input, durationSeconds, logBase);
      if (outcome === 'ownership-lost') recordBusinessOutcome('ownership_lost', { 'payment.outcome': 'ownership_lost' });
      else if (result.status === 'FAILED') recordBusinessOutcome('failed', { 'payment.outcome': 'failed' });
      else if (result.status === 'TIMEOUT') recordBusinessOutcome('timeout', { 'payment.outcome': 'timeout' });
      else recordBusinessOutcome(result.status.toLowerCase(), { 'payment.outcome': result.status.toLowerCase() });
      return outcome;
    });
  }

  private async persistProviderResultInner(
    input: {
      claimed: ClaimedPayment;
      result: PaymentResult;
      correlationId: string;
      messageId?: string;
      reconciliation: boolean;
      started: number;
    },
    durationSeconds: number,
    logBase: Record<string, unknown>,
  ): Promise<'finalized' | 'ownership-lost' | 'already-terminal'> {
    const { claimed, result, correlationId, messageId, reconciliation } = input;
    if (result.status === 'SUCCEEDED') {
      const outcome = await this.payments.finalizeSuccess({
        paymentId: claimed.id,
        orderId: claimed.orderId,
        processingToken: claimed.processingToken,
        messageId,
        correlationId,
      });
      this.logOutcome(outcome, { msg: 'Payment succeeded', ...logBase, paymentStatus: 'SUCCEEDED' });
      if (outcome === 'finalized') this.metrics?.recordPaymentDuration('succeeded', durationSeconds, reconciliation);
      return outcome;
    }

    if (result.status === 'FAILED') {
      const outcome = await this.payments.finalizeFailure({
        paymentId: claimed.id,
        orderId: claimed.orderId,
        processingToken: claimed.processingToken,
        reason: result.reason,
        messageId,
        correlationId,
      });
      this.logOutcome(outcome, { msg: 'Payment failed', ...logBase, paymentStatus: 'FAILED' });
      if (outcome === 'finalized') this.metrics?.recordPaymentDuration('failed', durationSeconds, reconciliation);
      return outcome;
    }

    if (reconciliation && claimed.reconciliationAttempts >= this.settings.reconciliationMaxAttempts) {
      const outcome = await this.payments.exhaustReconciliation({
        paymentId: claimed.id,
        orderId: claimed.orderId,
        processingToken: claimed.processingToken,
        correlationId,
      });
      this.logOutcome(outcome, {
        msg: 'Payment reconciliation exhausted',
        ...logBase,
        paymentStatus: 'TIMEOUT',
        errorCode: 'RECONCILIATION_EXHAUSTED',
      });
      if (outcome === 'finalized') this.metrics?.recordPaymentDuration('exhausted', durationSeconds, true);
      return outcome;
    }

    const delayMs = calculateRetryDelayMs(
      reconciliation ? claimed.reconciliationAttempts : 1,
      this.settings.reconciliationBaseDelayMs,
      this.settings.reconciliationMaxDelayMs,
    );
    const outcome = await this.payments.persistTimeout({
      paymentId: claimed.id,
      orderId: claimed.orderId,
      processingToken: claimed.processingToken,
      retryDelayMs: delayMs,
      correlationId,
      reconciliation,
    });
    this.logOutcome(outcome, { msg: 'Payment timeout persisted', ...logBase, paymentStatus: 'TIMEOUT' });
    if (outcome === 'finalized') this.metrics?.recordPaymentDuration('timeout', durationSeconds, reconciliation);
    return outcome;
  }

  private async invokeProvider(operation: () => Promise<PaymentResult>, amount: bigint): Promise<PaymentResult> {
    if (amount < 0n) throw new Error('Persisted payment amount is invalid');
    const started = Date.now();
    let timer: NodeJS.Timeout | undefined;
    try {
      const result = await Promise.race([
        operation(),
        new Promise<PaymentResult>((resolve) => {
          timer = setTimeout(() => resolve({ status: 'TIMEOUT' }), this.settings.providerTimeoutMs);
        }),
      ]);
      this.logger.log({
        msg: 'Payment provider invocation completed',
        context: PaymentWorkerService.name,
        workerId: this.workerId,
        durationMs: Date.now() - started,
        paymentStatus: result.status,
      });
      return result;
    } finally {
      clearTimeout(timer);
    }
  }

  private async withPaymentLock<T>(
    paymentId: string,
    logBase: Record<string, unknown>,
    run: () => Promise<T>,
  ): Promise<T> {
    let release: (() => Promise<void>) | undefined;
    try {
      const lock = this.redis.createLock(`${PAYMENT_LOCK_KEY_PREFIX}${paymentId}`, this.settings.lockTtlMs, {
        retryAttempts: 0,
      });
      const handle = await lock.acquire();
      release = async () => {
        await lock.release(handle).catch(() => undefined);
      };
    } catch (error) {
      this.logger.warn({
        msg: 'Redis payment lock fallback',
        ...logBase,
        errorCode: 'REDIS_FALLBACK',
        err: describeError(error),
      });
    }

    try {
      return await run();
    } finally {
      await release?.();
    }
  }

  private logOutcome(
    outcome: 'finalized' | 'ownership-lost' | 'already-terminal',
    fields: Record<string, unknown>,
  ): void {
    if (outcome === 'ownership-lost') {
      this.logger.warn({ ...fields, msg: 'Payment ownership lost', errorCode: 'OWNERSHIP_LOST' });
      return;
    }
    this.logger.log({ ...fields, outcome });
  }
}
