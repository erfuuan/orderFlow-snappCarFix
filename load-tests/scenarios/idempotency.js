import http from 'k6/http';
import { check, sleep } from 'k6';
import { Counter, Rate, Trend } from 'k6/metrics';
import { BASE_URL, HTTP_THRESHOLDS, UNEXPECTED_ERROR_RATE, positiveIntEnv } from '../config.js';
import { authenticate, authHeaders } from '../helpers/auth.js';
import {
  createProduct,
  getOrder,
  isTerminalStatus,
  listCustomerOrders,
  safeJson,
  uniqueId,
} from '../helpers/orders.js';

const BURST_SIZE = positiveIntEnv('VUS', 100);
const SETTLE_TIMEOUT_MS = 60000;
const POLL_INTERVAL_MS = 2000;

const createdCount = new Counter('idempotency_created');
const replayCount = new Counter('idempotency_replays');
const rateLimited = new Counter('idempotency_rate_limited');
const violations = new Counter('idempotency_violations');
const unexpectedErrorRate = new Rate('unexpected_error_rate');
const settleTime = new Trend('idempotency_settle_ms', true);

export const options = {
  scenarios: {
    burst: {
      executor: 'per-vu-iterations',
      vus: BURST_SIZE,
      iterations: 1,
      exec: 'burst',
      maxDuration: '1m',
    },
    verify: {
      executor: 'per-vu-iterations',
      vus: 1,
      iterations: 1,
      exec: 'verify',
      startTime: '5s',
      maxDuration: '2m',
    },
  },
  thresholds: {
    ...HTTP_THRESHOLDS,
    unexpected_error_rate: [`rate<${UNEXPECTED_ERROR_RATE}`],
    idempotency_created: ['count==1'],
    idempotency_replays: [`count==${BURST_SIZE - 1}`],
    idempotency_rate_limited: ['count==0'],
    idempotency_violations: ['count==0'],
  },
};

export function setup() {
  const runId = uniqueId('idem');
  const auth = authenticate();
  const primary = createProduct(auth.accessToken, {
    name: `idem-${runId}-primary`,
    type: 'DIGITAL',
    price: '120000',
  });
  const alternate = createProduct(auth.accessToken, {
    name: `idem-${runId}-alternate`,
    type: 'DIGITAL',
    price: '120000',
  });
  const data = {
    runId,
    accessToken: auth.accessToken,
    customerId: auth.customer.id,
    idempotencyKey: `idem-${runId}`,
    items: [{ productId: primary.id, quantity: 1 }],
    conflictItems: [{ productId: alternate.id, quantity: 1 }],
    expectedTotalAmount: primary.price,
  };
  console.log(
    `IDEMPOTENCY_CONTEXT ${JSON.stringify({
      runId,
      customerId: data.customerId,
      idempotencyKey: data.idempotencyKey,
      primaryProductId: primary.id,
      alternateProductId: alternate.id,
    })}`,
  );
  return data;
}

function track(response) {
  const unexpected = response.status !== 429 && (response.status < 200 || response.status >= 300);
  unexpectedErrorRate.add(unexpected);
  return response;
}

export function burst(data) {
  const response = http.post(
    `${BASE_URL}/orders`,
    JSON.stringify({ customerId: data.customerId, items: data.items }),
    {
      headers: { ...authHeaders(data.accessToken), 'Idempotency-Key': data.idempotencyKey },
      tags: { endpoint: 'idempotency_burst' },
    },
  );

  if (response.status === 429) {
    rateLimited.add(1);
    unexpectedErrorRate.add(false);
    return;
  }
  if (response.status !== 200 && response.status !== 201) {
    unexpectedErrorRate.add(true);
    check(response, { 'burst: HTTP 200 replay or 201 created': () => false });
    return;
  }
  unexpectedErrorRate.add(false);
  if (response.status === 201) createdCount.add(1);
  else replayCount.add(1);

  const body = safeJson(response);
  check(response, {
    'burst: successful response has valid order payload': () =>
      typeof body?.id === 'string' &&
      body.id.length > 0 &&
      body?.customerId === data.customerId &&
      body?.totalAmount === data.expectedTotalAmount,
  });
  if (
    typeof body?.id !== 'string' ||
    body.id.length === 0 ||
    body.customerId !== data.customerId ||
    body.totalAmount !== data.expectedTotalAmount
  ) {
    violations.add(1);
  }
}

function addViolation(label, ok) {
  check(ok, { [label]: (value) => value === true });
  if (!ok) violations.add(1);
}

export function verify(data) {
  // The customer is unique to this run and only one idempotency key was used, so the
  // list total is the authoritative check that all responses reference one order.
  const initialList = listCustomerOrders(data.accessToken, data.customerId);
  unexpectedErrorRate.add(!initialList.ok);
  check(initialList, {
    'verify: customer order list succeeds': (l) => l.ok,
    'verify: exactly one order exists': (l) => l.ok && l.total === 1 && l.orders.length === 1,
  });
  if (!initialList.ok || initialList.total !== 1 || initialList.orders.length !== 1) {
    violations.add(1);
    console.log(
      `IDEMPOTENCY_RESULT ${JSON.stringify({
        runId: data.runId,
        ok: false,
        reason: 'unexpected order count',
        listStatus: initialList.status,
        total: initialList.total,
        orders: initialList.orders.length,
      })}`,
    );
    return;
  }

  const orderId = initialList.orders[0].id;

  const detailResponse = track(getOrder(data.accessToken, orderId));
  const detail = safeJson(detailResponse);
  const orderCreatedEvents = Array.isArray(detail?.events)
    ? detail.events.filter((event) => event.eventType === 'ORDER_CREATED').length
    : -1;
  const detailOk =
    detailResponse.status === 200 &&
    detail?.id === orderId &&
    Array.isArray(detail?.items) &&
    detail.items.length === 1 &&
    detail.items[0]?.productId === data.items[0].productId &&
    detail?.payment?.orderId === orderId &&
    orderCreatedEvents === 1;
  check(detailResponse, {
    'verify: order has one item, one payment and one ORDER_CREATED event': () => detailOk,
  });
  if (!detailOk) violations.add(1);

  // Wait for asynchronous payment/fulfillment to settle before the external DB checks.
  const waitStartedAt = Date.now();
  let terminal = false;
  let lastStatus = detail?.status ?? null;
  while (Date.now() - waitStartedAt < SETTLE_TIMEOUT_MS) {
    const pollResponse = track(getOrder(data.accessToken, orderId));
    if (pollResponse.status === 200) {
      const polled = safeJson(pollResponse);
      lastStatus = polled?.status ?? lastStatus;
      if (isTerminalStatus(lastStatus)) {
        terminal = true;
        settleTime.add(Date.now() - waitStartedAt);
        break;
      }
    }
    sleep(POLL_INTERVAL_MS / 1000);
  }
  check(terminal, { 'verify: order reaches a terminal status within 60s': (value) => value === true });

  // Same key, different payload must be rejected with 409 without creating another order.
  // 409 is the expected business response here, so only other non-2xx statuses are unexpected.
  const conflictResponse = http.post(
    `${BASE_URL}/orders`,
    JSON.stringify({ customerId: data.customerId, items: data.conflictItems }),
    {
      headers: { ...authHeaders(data.accessToken), 'Idempotency-Key': data.idempotencyKey },
      tags: { endpoint: 'idempotency_conflict' },
    },
  );
  if (conflictResponse.status === 429) {
    rateLimited.add(1);
    unexpectedErrorRate.add(false);
  } else {
    unexpectedErrorRate.add(conflictResponse.status !== 409);
  }
  addViolation('verify: same key with different payload returns 409', conflictResponse.status === 409);

  const finalList = listCustomerOrders(data.accessToken, data.customerId);
  unexpectedErrorRate.add(!finalList.ok);
  addViolation(
    'verify: order count stays one after conflict',
    finalList.ok && finalList.total === 1 && finalList.orders.length === 1,
  );

  console.log(
    `IDEMPOTENCY_RESULT ${JSON.stringify({
      runId: data.runId,
      customerId: data.customerId,
      idempotencyKey: data.idempotencyKey,
      orderId,
      orderStatus: lastStatus,
      terminal,
      conflictStatus: conflictResponse.status,
      finalOrderCount: finalList.total,
      detailOk,
    })}`,
  );
}
