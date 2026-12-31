import { defaultMetricsPort, normalizeFailureReason } from './metrics.constants.js';

describe('metrics constants', () => {
  const originalArgv = process.argv;

  afterEach(() => {
    process.argv = originalArgv;
  });

  it('selects local metrics ports from the process mode', () => {
    process.argv = ['node', 'main.js', '--all'];
    expect(defaultMetricsPort()).toBe(9100);
    process.argv = ['node', 'main.js', '--worker'];
    expect(defaultMetricsPort()).toBe(9100);
    process.argv = ['node', 'main.js', '--backend'];
    expect(defaultMetricsPort()).toBe(9100);
    process.argv = ['node', 'main.js', '--worker-payment'];
    expect(defaultMetricsPort()).toBe(9101);
    process.argv = ['node', 'main.js', '--worker-physical'];
    expect(defaultMetricsPort()).toBe(9104);
    process.argv = ['node', 'main.js', '--worker-outbox'];
    expect(defaultMetricsPort()).toBe(9105);
    process.argv = ['node', 'main.js', '--worker-recovery'];
    expect(defaultMetricsPort()).toBe(9106);
  });

  it('normalizes failure reasons to a finite set', () => {
    expect(normalizeFailureReason('Insufficient inventory for SKU')).toBe('insufficient_inventory');
    expect(normalizeFailureReason('retry later')).toBe('retry');
    expect(normalizeFailureReason('order 123 exploded with user input')).toBe('business_failure');
  });
});
