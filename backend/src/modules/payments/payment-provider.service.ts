import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { readPaymentSettings, type PaymentSettings } from './payment.config.js';

export type PaymentResult =
  | { status: 'SUCCEEDED' }
  | { status: 'FAILED'; reason: string }
  | { status: 'TIMEOUT' };

const REFERENCE_MAX_LENGTH = 255;

/**
 * Deterministic payment simulator. Outcomes are derived from the payment reference
 * so every worker instance and restart produces the same result.
 *
 * Changing simulation rates while unresolved payments exist may change simulated
 * outcomes unless the mapping stays stable. This simulator does not execute or
 * persist real financial charges. A real provider must support durable idempotency
 * keys and authoritative transaction status inquiries.
 */
@Injectable()
export class PaymentProviderService {
  private readonly settings: PaymentSettings;

  constructor(config: ConfigService) {
    this.settings = readPaymentSettings(config);
  }

  async charge(reference: string, amount: bigint): Promise<PaymentResult> {
    this.assertInputs(reference, amount);
    return this.initialOutcome(reference);
  }

  async getPaymentStatus(reference: string): Promise<PaymentResult> {
    this.assertInputs(reference, 0n);
    const initial = this.initialOutcome(reference);
    if (initial.status !== 'TIMEOUT') return initial;
    return this.reconciledTimeoutOutcome(reference);
  }

  private initialOutcome(reference: string): PaymentResult {
    const bucket = this.bucket(reference);
    if (bucket < this.settings.simulationSuccessRate) return { status: 'SUCCEEDED' };
    if (bucket < this.settings.simulationSuccessRate + this.settings.simulationFailureRate) {
      return { status: 'FAILED', reason: 'simulated payment declined' };
    }
    return { status: 'TIMEOUT' };
  }

  private reconciledTimeoutOutcome(reference: string): PaymentResult {
    const bucket = this.bucket(`${reference}:reconcile`);
    if (bucket < 50) return { status: 'SUCCEEDED' };
    return { status: 'FAILED', reason: 'simulated payment declined after timeout' };
  }

  private bucket(input: string): number {
    const hash = createHash('sha256').update(input).digest();
    return hash.readUInt32BE(0) % 100;
  }

  private assertInputs(reference: string, amount: bigint): void {
    if (typeof reference !== 'string' || reference.trim() === '' || reference.length > REFERENCE_MAX_LENGTH) {
      throw new Error('Payment reference is invalid');
    }
    if (typeof amount !== 'bigint' || amount < 0n) {
      throw new Error('Payment amount must be a non-negative bigint');
    }
  }
}
