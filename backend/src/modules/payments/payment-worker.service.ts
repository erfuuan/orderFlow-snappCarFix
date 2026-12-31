import { randomUUID } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { describeError } from '../../common/describe-error.js';
import { PaymentStatus } from '../../database/generated/client.js';
import { RedisService } from '../../infrastructure/redis/redis.service.js';
import { calculateRetryDelayMs } from '../../infrastructure/outbox/outbox.retry.js';
import { readPaymentSettings, type PaymentSettings } from './payment.config.js';
import { PAYMENT_LOCK_KEY_PREFIX } from './payment.constants.js';
import type { PaymentRequestedEnvelope } from './payment-message.js';
import { PaymentProviderService, type PaymentResult } from './payment-provider.service.js';
import { PaymentsService, sanitizePaymentReason, type ClaimedPayment } from './payments.service.js';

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
        this.logger.log({ msg: 'Duplicate payment message detected', ...logBase });
        return { action: 'ack' };
      }

      const context = await this.payments.loadContext(payload.paymentId, payload.orderId);
      if (context === 'missing' || context === 'mismatch') {
        return { action: 'dlq', reason: 'Payment does not belong to the order in the message', errorCode: 'INVALID_RELATIONSHIP' };
      }
      if (context.payment.status === PaymentStatus.SUCCEEDED || context.payment.status === PaymentStatus.FAILED) {
        await this.payments.recordTerminalMessage(messageId);
        this.logger.log({
          msg: 'Terminal payment detected',
          ...logBase,
          paymentStatus: context.payment.status,
        });
        return { action: 'ack' };
      }

      return await this.withPaymentLock(payload.paymentId, logBase, async () => {
        const claim = await this.payments.claimForCharge({
          paymentId: payload.paymentId,
          orderId: payload.orderId,
          messageId,
          leaseDurationMs: this.settings.processingLeaseMs,
          maxAttempts: this.settings.maxAttempts,
          correlationId,
        });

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
        return this.executeCharge(claim.claimed, envelope, started);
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
    const started = Date.now();
    const claim = await this.payments.claimForCharge({
      paymentId,
      orderId,
      leaseDurationMs: this.settings.processingLeaseMs,
      maxAttempts: this.settings.maxAttempts,
      correlationId: orderId,
    });
    if (claim.kind !== 'claimed') return;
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
  }

  async reconcileClaimed(claimed: ClaimedPayment, correlationId: string): Promise<void> {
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

    const result = await this.invokeProvider(() => this.provider.getPaymentStatus(claimed.reference), claimed.amount);
    await this.persistProviderResult({
      claimed,
      result,
      correlationId,
      messageId: undefined,
      reconciliation: true,
      started,
    });
  }

  private async executeCharge(
    claimed: ClaimedPayment,
    envelope: PaymentRequestedEnvelope,
    started: number,
  ): Promise<PaymentHandleResult> {
    const result = await this.invokeProvider(
      () => this.provider.charge(claimed.reference, claimed.amount),
      claimed.amount,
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

    if (result.status === 'SUCCEEDED') {
      const outcome = await this.payments.finalizeSuccess({
        paymentId: claimed.id,
        orderId: claimed.orderId,
        processingToken: claimed.processingToken,
        messageId,
        correlationId,
      });
      this.logOutcome(outcome, { msg: 'Payment succeeded', ...logBase, paymentStatus: 'SUCCEEDED' });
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
