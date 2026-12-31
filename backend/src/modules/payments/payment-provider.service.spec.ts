import type { ConfigService } from '@nestjs/config';
import { PaymentProviderService } from './payment-provider.service.js';

const settings: Record<string, number> = {
  'payment.consumerPrefetch': 10,
  'payment.providerTimeoutMs': 5000,
  'payment.processingLeaseMs': 60_000,
  'payment.maxAttempts': 5,
  'payment.retryDelayMs': 10_000,
  'payment.retryMaxAttempts': 5,
  'payment.recoveryBatchSize': 100,
  'payment.recoveryConcurrency': 10,
  'payment.reconciliationMaxAttempts': 5,
  'payment.reconciliationBaseDelayMs': 10_000,
  'payment.reconciliationMaxDelayMs': 60_000,
  'payment.lockTtlMs': 15_000,
  'payment.shutdownTimeoutMs': 30_000,
  'payment.simulationSuccessRate': 80,
  'payment.simulationFailureRate': 15,
  'payment.simulationTimeoutRate': 5,
};

function createProvider(overrides: Record<string, number> = {}) {
  const config = {
    getOrThrow: (key: string) => {
      if (key === 'payment.recoveryCronExpression') return '*/10 * * * * *';
      return overrides[key] ?? settings[key];
    },
  } as unknown as ConfigService;
  return new PaymentProviderService(config);
}

async function findReference(provider: PaymentProviderService, status: PaymentResultStatus): Promise<string> {
  for (let index = 0; index < 5000; index += 1) {
    const reference = `pay_sim_${status}_${index}`;
    const result = await provider.charge(reference, 1000n);
    if (result.status === status) return reference;
  }
  throw new Error(`Unable to find a ${status} reference`);
}

type PaymentResultStatus = 'SUCCEEDED' | 'FAILED' | 'TIMEOUT';

describe('PaymentProviderService', () => {
  it('returns deterministic success, failure and timeout outcomes', async () => {
    const provider = createProvider();
    const success = await findReference(provider, 'SUCCEEDED');
    const failure = await findReference(provider, 'FAILED');
    const timeout = await findReference(provider, 'TIMEOUT');

    await expect(provider.charge(success, 1000n)).resolves.toEqual({ status: 'SUCCEEDED' });
    await expect(provider.charge(failure, 1000n)).resolves.toMatchObject({ status: 'FAILED' });
    await expect(provider.charge(timeout, 1000n)).resolves.toEqual({ status: 'TIMEOUT' });
  });

  it('keeps results stable across repeated calls and service instances', async () => {
    const first = createProvider();
    const second = createProvider();
    const reference = await findReference(first, 'SUCCEEDED');
    await expect(first.charge(reference, 2500n)).resolves.toEqual(await first.charge(reference, 2500n));
    await expect(second.charge(reference, 2500n)).resolves.toEqual(await first.charge(reference, 999n));
    await expect(second.getPaymentStatus(reference)).resolves.toEqual({ status: 'SUCCEEDED' });
  });

  it('reconciles timeout references to a stable terminal outcome', async () => {
    const provider = createProvider();
    const timeout = await findReference(provider, 'TIMEOUT');
    const first = await provider.getPaymentStatus(timeout);
    const second = await provider.getPaymentStatus(timeout);
    expect(['SUCCEEDED', 'FAILED']).toContain(first.status);
    expect(second).toEqual(first);
    await expect(provider.charge(timeout, 1000n)).resolves.toEqual({ status: 'TIMEOUT' });
  });

  it('does not change a definitive success or failure during reconciliation', async () => {
    const provider = createProvider();
    const success = await findReference(provider, 'SUCCEEDED');
    const failure = await findReference(provider, 'FAILED');
    await expect(provider.getPaymentStatus(success)).resolves.toEqual({ status: 'SUCCEEDED' });
    await expect(provider.getPaymentStatus(failure)).resolves.toMatchObject({ status: 'FAILED' });
  });

  it('rejects invalid provider inputs', async () => {
    const provider = createProvider();
    await expect(provider.charge('', 1000n)).rejects.toThrow(/reference/);
    await expect(provider.charge('pay_ok', -1n)).rejects.toThrow(/amount/);
    await expect(provider.getPaymentStatus('')).rejects.toThrow(/reference/);
  });
});
