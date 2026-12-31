import { isIntegrityFailureReason, nextManualRetryMaxAttempts } from './order-retry.constants.js';

describe('manual retry attempt budget', () => {
  it('raises maxAttempts without resetting attempts', () => {
    expect(nextManualRetryMaxAttempts(3, 3, 3, 12)).toBe(6);
  });

  it('does not lower an existing valid maxAttempts value', () => {
    expect(nextManualRetryMaxAttempts(3, 10, 3, 12)).toBe(10);
  });

  it('caps the new budget at the lifetime limit', () => {
    expect(nextManualRetryMaxAttempts(11, 12, 3, 12)).toBe(12);
  });

  it('rejects retry when attempts have reached the lifetime limit', () => {
    expect(nextManualRetryMaxAttempts(12, 12, 3, 12)).toBeNull();
  });

  it('keeps an existing maxAttempts that already exceeds the lifetime limit', () => {
    expect(nextManualRetryMaxAttempts(10, 20, 3, 12)).toBe(20);
  });

  it('rejects integrity failure reasons', () => {
    expect(isIntegrityFailureReason('INSUFFICIENT_INVENTORY')).toBe(false);
    expect(isIntegrityFailureReason('INVALID_RELATIONSHIP')).toBe(true);
    expect(isIntegrityFailureReason('INCONSISTENT_PHYSICAL_FULFILLMENT')).toBe(true);
    expect(isIntegrityFailureReason('Order item does not belong to the order')).toBe(true);
  });
});
