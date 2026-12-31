import { check, sleep } from 'k6';
import { Counter, Rate, Trend } from 'k6/metrics';
import exec from 'k6/execution';
import { HTTP_THRESHOLDS, UNEXPECTED_ERROR_RATE, positiveIntEnv } from '../config.js';
import { authenticate } from '../helpers/auth.js';
import {
  createCatalog,
  createOrder,
  getOrder,
  isTerminalStatus,
  safeJson,
  uniqueId,
} from '../helpers/orders.js';

// One order per VU; types cycle through DIGITAL, SUBSCRIPTION, PHYSICAL and MIXED.
// With the default 4 VUs every product type and a mixed order are covered once.
const TOTAL_ORDERS = positiveIntEnv('VUS', 4);
const ORDER_TYPES = ['DIGITAL', 'SUBSCRIPTION', 'PHYSICAL', 'MIXED'];
const POLL_INTERVAL_MS = 1000;
const SETTLE_TIMEOUT_MS = 90000;

const ordersCreated = new Counter('e2e_orders_created');
const ordersCompleted = new Counter('e2e_orders_completed');
const ordersFailed = new Counter('e2e_orders_failed');
const ordersPaymentFailed = new Counter('e2e_orders_payment_failed');
const ordersPartiallyFailed = new Counter('e2e_orders_partially_failed');
const ordersUnresolved = new Counter('e2e_orders_unresolved');
const orderViolations = new Counter('e2e_order_violations');
const rateLimited = new Counter('rate_limited_responses');
const completionSuccessRate = new Rate('e2e_completion_success_rate');
const partialFailureRate = new Rate('e2e_partial_failure_rate');
const unresolvedRate = new Rate('e2e_unresolved_rate');
const unexpectedErrorRate = new Rate('unexpected_error_rate');
const orderAcceptance = new Trend('order_acceptance_ms', true);
const paymentProcessing = new Trend('payment_processing_ms', true);
const orderCompletion = new Trend('order_completion_ms', true);

export const options = {
  scenarios: {
    e2e: {
      executor: 'per-vu-iterations',
      vus: TOTAL_ORDERS,
      iterations: 1,
      maxDuration: '3m',
    },
  },
  thresholds: {
    ...HTTP_THRESHOLDS,
    unexpected_error_rate: [`rate<${UNEXPECTED_ERROR_RATE}`],
    e2e_orders_created: [`count==${TOTAL_ORDERS}`],
    e2e_order_violations: ['count==0'],
    e2e_orders_unresolved: ['count==0'],
    order_acceptance_ms: ['p(95)<500'],
    order_completion_ms: ['p(95)<60000'],
  },
};

export function setup() {
  const runId = uniqueId('e2e');
  const auth = authenticate();
  const products = createCatalog(auth.accessToken, runId, { physicalStock: 1000 });
  const data = {
    runId,
    accessToken: auth.accessToken,
    customerId: auth.customer.id,
    products: {
      DIGITAL: products.digital,
      SUBSCRIPTION: products.subscription,
      PHYSICAL: products.physical,
    },
  };
  console.log(
    `E2E_CONTEXT ${JSON.stringify({
      runId,
      customerId: data.customerId,
      productIds: {
        DIGITAL: products.digital.id,
        SUBSCRIPTION: products.subscription.id,
        PHYSICAL: products.physical.id,
      },
      totalOrders: TOTAL_ORDERS,
      startedAt: new Date().toISOString(),
    })}`,
  );
  return data;
}

function itemsForType(products, orderType) {
  if (orderType === 'DIGITAL') return [{ productId: products.DIGITAL.id, quantity: 1 }];
  if (orderType === 'SUBSCRIPTION') return [{ productId: products.SUBSCRIPTION.id, quantity: 1 }];
  if (orderType === 'PHYSICAL') return [{ productId: products.PHYSICAL.id, quantity: 1 }];
  return [
    { productId: products.DIGITAL.id, quantity: 1 },
    { productId: products.SUBSCRIPTION.id, quantity: 1 },
    { productId: products.PHYSICAL.id, quantity: 1 },
  ];
}

function expectedItemTypes(orderType) {
  if (orderType === 'MIXED') return ['DIGITAL', 'SUBSCRIPTION', 'PHYSICAL'];
  return [orderType];
}

function unexpected(response) {
  return response.status !== 429 && (response.status < 200 || response.status >= 300);
}

function completedItemsHaveFulfillment(items) {
  return items.every((item) => {
    if (item.status !== 'COMPLETED') return false;
    if (item.productType === 'DIGITAL') return Boolean(item.digitalEntitlement);
    if (item.productType === 'SUBSCRIPTION') return Boolean(item.subscriptionActivation);
    if (item.productType === 'PHYSICAL') {
      return Boolean(item.shipment) && item.inventoryReservation?.status === 'CONFIRMED';
    }
    return false;
  });
}

export default function (data) {
  const vu = exec.vu.idInTest;
  const orderType = ORDER_TYPES[(vu - 1) % ORDER_TYPES.length];
  const idempotencyKey = `e2e-${data.runId}-${vu}`;
  const expectedTypes = expectedItemTypes(orderType);
  const items = itemsForType(data.products, orderType);

  const createdStart = Date.now();
  const createResponse = createOrder(
    data.accessToken,
    data.customerId,
    items,
    idempotencyKey,
    { order_type: orderType, purpose: 'e2e' },
  );
  orderAcceptance.add(Date.now() - createdStart, { order_type: orderType });

  if (createResponse.status === 429) {
    rateLimited.add(1);
    unexpectedErrorRate.add(false);
    completionSuccessRate.add(false);
    partialFailureRate.add(false);
    unresolvedRate.add(true);
    ordersUnresolved.add(1);
    console.log(`E2E_RESULT ${JSON.stringify({ runId: data.runId, vu, orderType, status: 'RATE_LIMITED' })}`);
    return;
  }
  unexpectedErrorRate.add(unexpected(createResponse));
  const created = safeJson(createResponse);
  if (createResponse.status !== 201 || typeof created?.id !== 'string' || created.customerId !== data.customerId) {
    orderViolations.add(1);
    completionSuccessRate.add(false);
    partialFailureRate.add(false);
    unresolvedRate.add(true);
    ordersUnresolved.add(1);
    check(createResponse, { 'e2e: order creation returns 201': () => false });
    console.log(
      `E2E_RESULT ${JSON.stringify({
        runId: data.runId,
        vu,
        orderType,
        status: 'CREATE_FAILED',
        httpStatus: createResponse.status,
        body: createResponse.body?.slice(0, 300),
      })}`,
    );
    return;
  }
  ordersCreated.add(1, { order_type: orderType });
  check(createResponse, { 'e2e: order creation returns 201 with expected amount': () => typeof created.totalAmount === 'string' });

  const orderId = created.id;
  const pollStartedAt = Date.now();
  let terminal = false;
  let detail = null;
  let polls = 0;

  while (Date.now() - pollStartedAt < SETTLE_TIMEOUT_MS) {
    polls += 1;
    const response = getOrder(data.accessToken, orderId);
    if (response.status === 429) {
      rateLimited.add(1);
      unexpectedErrorRate.add(false);
    } else {
      unexpectedErrorRate.add(unexpected(response));
    }
    if (response.status === 200) {
      const parsed = safeJson(response);
      if (parsed) {
        detail = parsed;
        if (isTerminalStatus(detail.status)) {
          terminal = true;
          break;
        }
      }
    }
    sleep(POLL_INTERVAL_MS / 1000);
  }

  const observedMs = Date.now() - pollStartedAt;
  if (!terminal || !detail) {
    ordersUnresolved.add(1, { order_type: orderType });
    completionSuccessRate.add(false);
    partialFailureRate.add(false);
    unresolvedRate.add(true);
    check(detail, { 'e2e: order reaches terminal status within 90s': () => false });
    console.log(
      `E2E_RESULT ${JSON.stringify({
        runId: data.runId,
        vu,
        orderType,
        orderId,
        outcome: 'UNRESOLVED',
        lastStatus: detail?.status ?? null,
        polls,
        observedMs,
        timeoutMs: SETTLE_TIMEOUT_MS,
      })}`,
    );
    return;
  }

  const status = detail.status;
  const paymentStatus = detail.payment?.status ?? null;
  const detailItems = Array.isArray(detail.items) ? detail.items : [];
  const createdAt = Date.parse(detail.createdAt);
  const terminalAt = Date.parse(detail.completedAt || detail.updatedAt);
  const completionMs = Number.isFinite(createdAt) && Number.isFinite(terminalAt) ? Math.max(0, terminalAt - createdAt) : null;
  if (completionMs !== null) orderCompletion.add(completionMs, { order_type: orderType, outcome: status });

  const paymentCreatedAt = Date.parse(detail.payment?.createdAt);
  const paymentResolvedAt = Date.parse(detail.payment?.paidAt || detail.payment?.updatedAt);
  const paymentMs =
    Number.isFinite(paymentCreatedAt) && Number.isFinite(paymentResolvedAt)
      ? Math.max(0, paymentResolvedAt - paymentCreatedAt)
      : null;
  if (paymentMs !== null) {
    paymentProcessing.add(paymentMs, { order_type: orderType, payment_status: paymentStatus });
  }

  const isCompleted = status === 'COMPLETED';
  const isPartial = status === 'PARTIALLY_FAILED';
  completionSuccessRate.add(isCompleted);
  partialFailureRate.add(isPartial);
  unresolvedRate.add(false);

  if (isCompleted) ordersCompleted.add(1, { order_type: orderType });
  if (status === 'FAILED') ordersFailed.add(1, { order_type: orderType });
  if (status === 'PARTIALLY_FAILED') ordersPartiallyFailed.add(1, { order_type: orderType });
  if (paymentStatus === 'FAILED') ordersPaymentFailed.add(1, { order_type: orderType });

  const actualItemTypes = detailItems.map((item) => item.productType).sort();
  const expectedSortedTypes = [...expectedTypes].sort();
  const itemsMatch =
    actualItemTypes.length === expectedSortedTypes.length &&
    actualItemTypes.every((type, index) => type === expectedSortedTypes[index]);

  let violationReason = null;
  if (!itemsMatch) {
    violationReason = 'order items do not match requested product types';
  } else if (status === 'COMPLETED') {
    if (paymentStatus !== 'SUCCEEDED') {
      violationReason = `completed order has payment status ${paymentStatus}`;
    } else if (!completedItemsHaveFulfillment(detailItems)) {
      violationReason = 'completed order has item missing fulfillment artifact';
    }
  } else if (status === 'FAILED') {
    if (paymentStatus !== 'FAILED') {
      violationReason = `failed order has payment status ${paymentStatus}`;
    } else if (!detailItems.every((item) => item.status === 'CANCELLED')) {
      violationReason = 'payment-failed order has non-cancelled item';
    }
  } else {
    // With fully stocked products, only COMPLETED (paid + fulfilled) and FAILED (payment failed)
    // are expected outcomes. PARTIALLY_FAILED is tracked separately and also flagged here.
    violationReason = `unexpected terminal order status ${status} (payment ${paymentStatus})`;
  }

  if (violationReason) {
    orderViolations.add(1, { order_type: orderType });
  }

  const result = {
    runId: data.runId,
    vu,
    orderType,
    orderId,
    status,
    paymentStatus,
    paymentAttempts: detail.payment?.attempts ?? null,
    paymentReconciliationAttempts: detail.payment?.reconciliationAttempts ?? null,
    itemStatuses: detailItems.map((item) => ({
      type: item.productType,
      status: item.status,
      failureReason: item.failureReason ?? null,
    })),
    completionMs,
    paymentMs,
    polls,
    observedMs,
    violationReason,
    createdAt: detail.createdAt,
    terminalAt: detail.completedAt || detail.updatedAt,
    finishedAt: new Date().toISOString(),
  };
  console.log(`E2E_RESULT ${JSON.stringify(result)}`);
  check(result, { 'e2e: order reached a valid terminal outcome': () => violationReason === null });
}
