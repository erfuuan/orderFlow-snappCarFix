import { sleep } from 'k6';
import { Counter, Rate, Trend } from 'k6/metrics';
import {
  HTTP_THRESHOLDS,
  UNEXPECTED_ERROR_RATE,
  durationEnv,
  positiveIntEnv,
} from '../config.js';
import { runMixedIteration, setupMixedWorkload } from '../helpers/orders.js';

const TARGET_VUS = positiveIntEnv('VUS', 50);
const HOLD_DURATION = durationEnv('DURATION', '2m');

const unexpectedErrorRate = new Rate('unexpected_error_rate');
const rateLimited = new Counter('rate_limited_responses');
const orderAcceptance = new Trend('order_acceptance_ms', true);
const metrics = { unexpectedErrorRate, rateLimited, orderAcceptance };

export const options = {
  scenarios: {
    mixed: {
      executor: 'ramping-vus',
      startVUs: 0,
      stages: [
        { duration: '1m', target: TARGET_VUS },
        { duration: HOLD_DURATION, target: TARGET_VUS },
        { duration: '1m', target: 0 },
      ],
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

// Module scope is isolated per VU, so the created-order pool persists across iterations.
let vuState = null;

export default function (data) {
  if (!vuState) vuState = { orderIds: [] };
  runMixedIteration(data, metrics, vuState);
  sleep(0.5);
}
