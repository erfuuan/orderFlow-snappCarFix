import { sleep } from 'k6';
import { Counter, Rate, Trend } from 'k6/metrics';
import { HTTP_THRESHOLDS, UNEXPECTED_ERROR_RATE, positiveIntEnv } from '../config.js';
import { runMixedIteration, setupMixedWorkload } from '../helpers/orders.js';

const BASELINE_VUS = positiveIntEnv('VUS', 10);
const PEAK_VUS = Math.max(positiveIntEnv('MAX_VUS', 100), BASELINE_VUS);

// Baseline 20s -> rapid ramp 10s -> spike hold 45s -> return ramp 10s -> recover 35s = 2 minutes.
const stages = [
  { duration: '20s', target: BASELINE_VUS },
  { duration: '10s', target: PEAK_VUS },
  { duration: '45s', target: PEAK_VUS },
  { duration: '10s', target: BASELINE_VUS },
  { duration: '35s', target: BASELINE_VUS },
];

const unexpectedErrorRate = new Rate('unexpected_error_rate');
const rateLimited = new Counter('rate_limited_responses');
const orderAcceptance = new Trend('order_acceptance_ms', true);
const metrics = { unexpectedErrorRate, rateLimited, orderAcceptance };

export const options = {
  scenarios: {
    mixed: {
      executor: 'ramping-vus',
      startVUs: BASELINE_VUS,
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
