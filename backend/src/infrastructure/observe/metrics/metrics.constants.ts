import { getAppMode, Worker } from '../../../common/app-mode.js';

export const METRICS_CRON_NAME = 'metrics-snapshot';
export const METRICS_PATH = '/metrics';

export const HTTP_DURATION_BUCKETS = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10];
export const WORK_DURATION_BUCKETS = [0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30];
export const ORDER_DURATION_BUCKETS = [0.5, 1, 2.5, 5, 10, 30, 60, 120, 300, 600, 1800];
export const REDIS_DURATION_BUCKETS = [0.001, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1];

export const LOCAL_METRICS_PORTS: Record<string, number> = {
  backend: 9100,
  all: 9100,
  [Worker.PAYMENT]: 9101,
  [Worker.DIGITAL]: 9102,
  [Worker.SUBSCRIPTION]: 9103,
  [Worker.PHYSICAL]: 9104,
  [Worker.OUTBOX]: 9105,
  [Worker.RECOVERY]: 9106,
};

export const TERMINAL_ORDER_STATUSES = new Set(['COMPLETED', 'FAILED', 'PARTIALLY_FAILED', 'CANCELLED']);

export const FULFILLMENT_REASONS = [
  'none',
  'insufficient_inventory',
  'business_failure',
  'retry',
  'exhausted',
  'ownership_lost',
  'transient',
] as const;

export type FulfillmentReason = (typeof FULFILLMENT_REASONS)[number];

export function defaultMetricsPort(): number {
  try {
    const { backend, workers } = getAppMode();
    if (backend && workers.length > 0) return LOCAL_METRICS_PORTS.all;
    if (backend) return LOCAL_METRICS_PORTS.backend;
    if (workers.length === Object.values(Worker).length) return LOCAL_METRICS_PORTS.all;
    return LOCAL_METRICS_PORTS[workers[0] ?? 'backend'] ?? 9100;
  } catch {
    return LOCAL_METRICS_PORTS.all;
  }
}

export function monotonicSeconds(): number {
  return Number(process.hrtime.bigint()) / 1e9;
}

export function normalizeFailureReason(reason: string | undefined, fallback: FulfillmentReason = 'business_failure'): FulfillmentReason {
  if (!reason) return fallback;
  const value = reason.toLowerCase();
  if (value.includes('insufficient') || value.includes('inventory')) return 'insufficient_inventory';
  if (value.includes('exhaust')) return 'exhausted';
  if (value.includes('ownership')) return 'ownership_lost';
  if (value.includes('retry') || value.includes('transient') || value.includes('conflict')) return 'retry';
  return fallback;
}
