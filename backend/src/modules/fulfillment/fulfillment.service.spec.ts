import { calculateRetryDelayMs } from '../../infrastructure/outbox/outbox.retry.js';
import { sanitizeFulfillmentReason } from './fulfillment.service.js';

describe('FulfillmentService helpers', () => {
  it('calculates bounded exponential retry delays with jitter', () => {
    const delay = calculateRetryDelayMs(3, 5000, 60_000, () => 0);
    expect(delay).toBe(10_000);
    const capped = calculateRetryDelayMs(8, 5000, 60_000, () => 1);
    expect(capped).toBe(60_000);
  });

  it('sanitizes failure reasons', () => {
    expect(sanitizeFulfillmentReason('  boom\nnow  ')).toBe('boom now');
  });
});
