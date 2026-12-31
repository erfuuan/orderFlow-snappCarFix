import { sleep } from 'k6';
import { Counter, Rate, Trend } from 'k6/metrics';
import { HTTP_THRESHOLDS, UNEXPECTED_ERROR_RATE, positiveIntEnv } from '../config.js';
import { runMixedIteration, setupMixedWorkload } from '../helpers/orders.js';

const MAX_VUS = positiveIntEnv('MAX_VUS', 200);

// 10 -> 50 -> 100 -> 150 -> MAX_VUS (default 200). Lower targets are clamped to MAX_VUS.
// Total duration: 360s (6 minutes).
const stages = [
  { duration: '15s', target: Math.min(10, MAX_VUS) },
  { duration: '30s', target: Math.min(10, MAX_VUS) },
  { duration: '30s', target: Math.min(50, MAX_VUS) },
  { duration: '30s', target: Math.min(50, MAX_VUS) },
  { duration: '30s', target: Math.min(100, MAX_VUS) },
  { duration: '45s', target: Math.min(100, MAX_VUS) },
  { duration: '30s', target: Math.min(150, MAX_VUS) },
  { duration: '45s', target: Math.min(150, MAX_VUS) },
  { duration: '30s', target: MAX_VUS },
  { duration: '60s', target: MAX_VUS },
  { duration: '15s', target: 0 },
];

const unexpectedErrorRate = new Rate('unexpected_error_rate');
const rateLimited = new Counter('rate_limited_responses');
const orderAcceptance = new Trend('order_acceptance_ms', true);
const metrics = { unexpectedErrorRate, rateLimited, orderAcceptance };

export const options = {
  scenarios: {
    mixed: {
      executor: 'ramping-vus',
      startVUs: 0,
      stages,
      gracefulRampDown: '30s',
    },
  },
  thresholds: {
    ...HTTP_THRESHOLDS,
    unexpected_error_rate: [`rate<${UNEXPECTED_ERROR_RATE}`],
    order_acceptance_ms: ['p(95)<500'],
  },
};

export function setup() {
  return setupMixedWorkload();
}

let vuState = null;

export default function (data) {
  if (!vuState) vuState = { orderIds: [] };
  runMixedIteration(data, metrics, vuState);
  sleep(0.5);
}
