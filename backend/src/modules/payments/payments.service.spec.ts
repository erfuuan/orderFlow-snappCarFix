import { sanitizePaymentReason } from './payments.service.js';

describe('PaymentsService helpers', () => {
  it('sanitizes unbounded failure reasons', () => {
    expect(sanitizePaymentReason('  declined   by issuer  ')).toBe('declined by issuer');
    expect(sanitizePaymentReason('x'.repeat(800)).length).toBe(500);
    expect(sanitizePaymentReason('   ')).toBe('payment failed');
  });
});
