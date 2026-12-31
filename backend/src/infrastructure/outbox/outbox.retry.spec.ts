import { calculateRetryDelayMs, sanitizeOutboxError } from './outbox.retry.js';

describe('outbox retry', () => {
  it('uses exponential backoff with jitter and respects the maximum delay', () => {
    expect(calculateRetryDelayMs(1, 1000, 60_000, () => 0)).toBe(500);
    expect(calculateRetryDelayMs(1, 1000, 60_000, () => 1)).toBe(1500);
    expect(calculateRetryDelayMs(8, 1000, 60_000, () => 1)).toBe(60_000);
  });

  it('sanitizes and truncates error messages', () => {
    expect(sanitizeOutboxError(new Error(' broker\nclosed '), 20)).toBe('broker closed');
    expect(sanitizeOutboxError('x'.repeat(20), 8)).toHaveLength(8);
  });
});
