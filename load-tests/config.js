// Shared k6 configuration.
// All values are provided as k6 environment arguments (--env / -e) with safe defaults.
// Credentials are never hardcoded: when PHONE and PASSWORD are omitted, each scenario
// setup creates a unique test customer through POST /auth/signup.

export const BASE_URL = (__ENV.BASE_URL || 'http://localhost:3000/api/v1').replace(/\/+$/, '');

export const PHONE = __ENV.PHONE || '';
export const PASSWORD = __ENV.PASSWORD || '';

// Initial engineering targets. These are test targets, not production SLAs.
export const LATENCY_P95_MS = 500;
export const LATENCY_P99_MS = 1000;
export const UNEXPECTED_ERROR_RATE = 0.01;

export const HTTP_THRESHOLDS = {
  http_req_duration: [`p(95)<${LATENCY_P95_MS}`, `p(99)<${LATENCY_P99_MS}`],
};

export function positiveIntEnv(name, fallback) {
  const raw = __ENV[name];
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1) {
    throw new Error(`${name} must be a positive integer, received "${raw}"`);
  }
  return value;
}

export function durationEnv(name, fallback) {
  return __ENV[name] || fallback;
}
