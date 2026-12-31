import { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { MetricsServerService } from './metrics-server.service.js';
import type { MetricsService } from './metrics.service.js';
import type { MetricsSnapshotService } from './metrics-snapshot.service.js';

describe('MetricsServerService', () => {
  const snapshot = { refreshRuntimeGauges: vi.fn() } as unknown as MetricsSnapshotService;

  beforeEach(() => {
    vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => vi.restoreAllMocks());

  it('does not listen when metrics are disabled', async () => {
    const metrics = { enabled: false } as MetricsService;
    const getOrThrow = vi.fn();
    const config = { getOrThrow } as unknown as ConfigService;
    const server = new MetricsServerService(metrics, snapshot, config);
    await server.onApplicationBootstrap();
    expect(getOrThrow).not.toHaveBeenCalled();
    await server.onApplicationShutdown();
  });

  it('serves Prometheus metrics and shuts down cleanly', async () => {
    const port = 19110;
    const metrics = {
      enabled: true,
      metrics: vi.fn().mockResolvedValue('orderflow_orders_created_total 1\n'),
      contentType: vi.fn(() => 'text/plain; version=0.0.4; charset=utf-8'),
    } as unknown as MetricsService;
    const config = {
      getOrThrow: (key: string) => (key === 'metrics.host' ? '127.0.0.1' : port),
    } as unknown as ConfigService;
    const server = new MetricsServerService(metrics, snapshot, config);

    await server.onApplicationBootstrap();
    const response = await fetch(`http://127.0.0.1:${port}/metrics`);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('text/plain');
    await expect(response.text()).resolves.toContain('orderflow_orders_created_total 1');

    const missing = await fetch(`http://127.0.0.1:${port}/orders`);
    expect(missing.status).toBe(404);

    await server.onApplicationShutdown();
    await expect(fetch(`http://127.0.0.1:${port}/metrics`)).rejects.toThrow();
  });
});
