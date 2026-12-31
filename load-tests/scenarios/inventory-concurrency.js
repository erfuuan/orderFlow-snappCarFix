import http from 'k6/http';
import { check, sleep } from 'k6';
import { Counter, Rate, Trend } from 'k6/metrics';
import exec from 'k6/execution';
import { BASE_URL, HTTP_THRESHOLDS, UNEXPECTED_ERROR_RATE, positiveIntEnv } from '../config.js';
import { authenticate, authHeaders } from '../helpers/auth.js';
import {
  createOrder,
  createProduct,
  getOrder,
  isTerminalStatus,
  listCustomerOrders,
  safeJson,
  uniqueId,
} from '../helpers/orders.js';

const BURST_SIZE = positiveIntEnv('VUS', 100);
// Keep stock well below the expected number of successful payments (~82% of the burst)
// so that paid orders genuinely compete for limited physical inventory.
const INITIAL_STOCK = 15;
const UNIT_PRICE = '350000';
const SETTLE_TIMEOUT_MS = 90000;
const POLL_INTERVAL_MS = 3000;
const INSUFFICIENT_INVENTORY = 'INSUFFICIENT_INVENTORY';

const ordersCreated = new Counter('inventory_orders_created');
const rateLimited = new Counter('inventory_rate_limited');
const violations = new Counter('inventory_consistency_violations');
const unresolved = new Counter('inventory_unresolved_orders');
const unexpectedErrorRate = new Rate('unexpected_error_rate');
const orderAcceptance = new Trend('order_acceptance_ms', true);
const orderCompletion = new Trend('order_completion_ms', true);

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
      startTime: '10s',
      maxDuration: '3m',
    },
  },
  thresholds: {
    ...HTTP_THRESHOLDS,
    unexpected_error_rate: [`rate<${UNEXPECTED_ERROR_RATE}`],
    inventory_orders_created: [`count==${BURST_SIZE}`],
    inventory_rate_limited: ['count==0'],
    inventory_consistency_violations: ['count==0'],
    inventory_unresolved_orders: ['count==0'],
    order_acceptance_ms: ['p(95)<500'],
  },
};

export function setup() {
  const runId = uniqueId('inv');
  const auth = authenticate();
  const product = createProduct(auth.accessToken, {
    name: `inv-${runId}-physical`,
    type: 'PHYSICAL',
    price: UNIT_PRICE,
    initialInventoryQuantity: INITIAL_STOCK,
  });
  const data = {
    runId,
    accessToken: auth.accessToken,
    customerId: auth.customer.id,
    productId: product.id,
    initialStock: INITIAL_STOCK,
    burstSize: BURST_SIZE,
    unitPrice: UNIT_PRICE,
  };
  console.log(
    `INVENTORY_CONTEXT ${JSON.stringify({
      runId,
      customerId: data.customerId,
      productId: data.productId,
      initialStock: INITIAL_STOCK,
      burstSize: BURST_SIZE,
      startedAt: new Date().toISOString(),
    })}`,
  );
  return data;
}

function unexpected(response) {
  return response.status !== 429 && (response.status < 200 || response.status >= 300);
}

export function burst(data) {
  const idempotencyKey = `inv-${data.runId}-${exec.vu.idInTest}`;
  const startedAt = Date.now();
  const response = createOrder(
    data.accessToken,
    data.customerId,
    [{ productId: data.productId, quantity: 1 }],
    idempotencyKey,
    { purpose: 'inventory_concurrency' },
  );
  orderAcceptance.add(Date.now() - startedAt, { purpose: 'inventory_concurrency' });

  if (response.status === 429) {
    rateLimited.add(1);
    unexpectedErrorRate.add(false);
    console.log(`INVENTORY_BURST ${JSON.stringify({ idempotencyKey, status: 429 })}`);
    return;
  }
  unexpectedErrorRate.add(unexpected(response));

  const body = safeJson(response);
  const ok =
    response.status === 201 &&
    typeof body?.id === 'string' &&
    body?.customerId === data.customerId &&
    body?.totalAmount === data.unitPrice;
  check(response, { 'burst: order creation returns 201 with expected payload': () => ok });
  if (response.status === 201 && ok) {
    ordersCreated.add(1);
    return;
  }
  violations.add(1);
  console.log(
    `INVENTORY_BURST ${JSON.stringify({
      idempotencyKey,
      status: response.status,
      body: response.body?.slice(0, 300),
    })}`,
  );
}

export function verify(data) {
  const headers = authHeaders(data.accessToken);
  let verifyViolations = 0;
  const violate = (reason, detail = {}) => {
    verifyViolations += 1;
    violations.add(1);
    console.log(`INVENTORY_VIOLATION ${JSON.stringify({ runId: data.runId, reason, ...detail })}`);
  };

  // Wait for all orders to reach a terminal status (payment timeouts reconcile via the recovery worker).
  const waitStartedAt = Date.now();
  let list = { ok: false, orders: [], total: 0, status: 0 };
  let terminalOrders = [];
  let allTerminal = false;
  while (Date.now() - waitStartedAt < SETTLE_TIMEOUT_MS) {
    list = listCustomerOrders(data.accessToken, data.customerId);
    unexpectedErrorRate.add(!list.ok);
    if (list.ok) {
      terminalOrders = list.orders.filter((order) => isTerminalStatus(order.status));
      if (list.orders.length > 0 && terminalOrders.length === list.orders.length) {
        allTerminal = true;
        break;
      }
    }
    sleep(POLL_INTERVAL_MS / 1000);
  }
  const settleMs = Date.now() - waitStartedAt;

  if (!allTerminal) {
    const remaining = list.orders.length - terminalOrders.length;
    unresolved.add(Math.max(remaining, 1));
    violate('orders did not all settle before verification timeout', {
      total: list.total,
      terminal: terminalOrders.length,
      settleTimeoutMs: SETTLE_TIMEOUT_MS,
    });
  }

  if (!list.ok) {
    violate('customer order list failed during verification', { status: list.status });
  }
  if (list.ok && list.total !== data.burstSize) {
    violate('persisted order count differs from burst size', {
      expected: data.burstSize,
      actual: list.total,
      listed: list.orders.length,
    });
  }

  let completed = 0;
  let insufficient = 0;
  let paymentFailed = 0;
  let partiallyFailed = 0;
  let otherTerminal = 0;
  let paidSucceeded = 0;
  let detailFailures = 0;
  const trackingCodes = new Set();
  let duplicateTrackingCodes = 0;

  for (const summary of list.orders) {
    const response = getOrder(data.accessToken, summary.id);
    unexpectedErrorRate.add(unexpected(response));
    if (response.status !== 200) {
      detailFailures += 1;
      violate('order detail retrieval failed', { orderId: summary.id, status: response.status });
      continue;
    }
    const detail = safeJson(response);
    if (!detail) {
      detailFailures += 1;
      violate('order detail response was not JSON', { orderId: summary.id });
      continue;
    }

    const status = detail.status;
    const paymentStatus = detail.payment?.status ?? null;
    const items = Array.isArray(detail.items) ? detail.items : [];

    if (detail.items?.length !== 1 || items[0]?.productId !== data.productId || items[0]?.quantity !== 1) {
      violate('order does not contain exactly the expected single physical item', {
        orderId: detail.id,
        items: items.map((item) => ({ productId: item.productId, quantity: item.quantity })),
      });
    }

    if (status === 'COMPLETED') {
      completed += 1;
      if (paymentStatus === 'SUCCEEDED') paidSucceeded += 1;
      const item = items[0];
      if (
        paymentStatus !== 'SUCCEEDED' ||
        item?.status !== 'COMPLETED' ||
        item?.failureReason !== null ||
        !item?.shipment?.trackingCode ||
        item?.inventoryReservation?.status !== 'CONFIRMED'
      ) {
        violate('completed order has inconsistent payment, item, reservation or shipment', {
          orderId: detail.id,
          paymentStatus,
          itemStatus: item?.status ?? null,
          itemFailureReason: item?.failureReason ?? null,
          reservationStatus: item?.inventoryReservation?.status ?? null,
          hasShipment: Boolean(item?.shipment),
        });
      }
      if (item?.shipment?.trackingCode) {
        if (trackingCodes.has(item.shipment.trackingCode)) duplicateTrackingCodes += 1;
        trackingCodes.add(item.shipment.trackingCode);
      }
      const completedAt = Date.parse(detail.completedAt || detail.updatedAt);
      const createdAt = Date.parse(detail.createdAt);
      if (Number.isFinite(completedAt) && Number.isFinite(createdAt)) {
        orderCompletion.add(Math.max(0, completedAt - createdAt), { outcome: 'COMPLETED' });
      }
    } else if (status === 'FAILED') {
      const item = items[0];
      if (paymentStatus === 'FAILED') {
        paymentFailed += 1;
        if (item?.status !== 'CANCELLED' || item?.shipment || item?.inventoryReservation?.status === 'CONFIRMED') {
          violate('payment-failed order unexpectedly holds inventory or shipment', {
            orderId: detail.id,
            itemStatus: item?.status ?? null,
            reservationStatus: item?.inventoryReservation?.status ?? null,
            hasShipment: Boolean(item?.shipment),
          });
        }
      } else if (paymentStatus === 'SUCCEEDED') {
        paidSucceeded += 1;
        if (item?.failureReason === INSUFFICIENT_INVENTORY) {
          insufficient += 1;
        } else {
          violate('paid order failed without INSUFFICIENT_INVENTORY reason', {
            orderId: detail.id,
            itemStatus: item?.status ?? null,
            itemFailureReason: item?.failureReason ?? null,
          });
        }
        if (item?.shipment || item?.inventoryReservation?.status === 'CONFIRMED') {
          violate('unfulfilled order unexpectedly holds a shipment or confirmed reservation', {
            orderId: detail.id,
            reservationStatus: item?.inventoryReservation?.status ?? null,
            hasShipment: Boolean(item?.shipment),
          });
        }
      } else {
        violate('failed order has unexpected payment status', { orderId: detail.id, paymentStatus });
      }
      const updatedAt = Date.parse(detail.updatedAt);
      const createdAt = Date.parse(detail.createdAt);
      if (Number.isFinite(updatedAt) && Number.isFinite(createdAt)) {
        orderCompletion.add(Math.max(0, updatedAt - createdAt), { outcome: 'FAILED' });
      }
    } else if (status === 'PARTIALLY_FAILED') {
      partiallyFailed += 1;
      violate('single-item physical order ended PARTIALLY_FAILED', { orderId: detail.id });
    } else if (status === 'CANCELLED') {
      otherTerminal += 1;
      violate('order unexpectedly ended CANCELLED', { orderId: detail.id });
    } else if (isTerminalStatus(status)) {
      otherTerminal += 1;
      violate('unexpected terminal status', { orderId: detail.id, status });
    }

    if (paymentStatus === 'SUCCEEDED' && status !== 'COMPLETED' && !(status === 'FAILED' && items[0]?.failureReason === INSUFFICIENT_INVENTORY)) {
      violate('paid order ended in an unverifiable state', {
        orderId: detail.id,
        status,
        paymentStatus,
        itemFailureReason: items[0]?.failureReason ?? null,
      });
    }
  }

  // Core inventory invariants: no oversell, no undersell, no negative or leaked reservations.
  const paidOrders = completed + insufficient;
  if (paidSucceeded !== paidOrders) {
    violate('succeeded payment count differs from settled paid orders', {
      paidSucceeded,
      completed,
      insufficient,
    });
  }
  const expectedCompleted = Math.min(paidOrders, data.initialStock);
  const expectedInsufficient = Math.max(0, paidOrders - data.initialStock);
  if (completed !== expectedCompleted || insufficient !== expectedInsufficient) {
    violate('settled order outcome does not match limited inventory capacity', {
      initialStock: data.initialStock,
      paidOrders,
      completed,
      expectedCompleted,
      insufficient,
      expectedInsufficient,
    });
  }
  if (duplicateTrackingCodes > 0) {
    violate('duplicate shipment tracking codes detected in run', { duplicateTrackingCodes });
  }

  let inventory = null;
  const inventoryResponse = http.get(`${BASE_URL}/inventories?productId=${data.productId}&limit=10`, {
    headers,
    tags: { endpoint: 'list_inventories' },
  });
  unexpectedErrorRate.add(unexpected(inventoryResponse));
  if (inventoryResponse.status !== 200) {
    violate('inventory lookup failed', { status: inventoryResponse.status });
  } else {
    const body = safeJson(inventoryResponse);
    inventory = body?.data?.find((row) => row.productId === data.productId) ?? null;
    if (!inventory) {
      violate('inventory row not returned for product', { productId: data.productId });
    } else {
      const available = inventory.availableQuantity;
      const reserved = inventory.reservedQuantity;
      const expectedAvailable = data.initialStock - completed;
      if (
        typeof available !== 'number' ||
        typeof reserved !== 'number' ||
        available < 0 ||
        reserved < 0 ||
        available !== expectedAvailable ||
        reserved !== 0
      ) {
        violate('inventory quantities violate consistency invariants', {
          available,
          reserved,
          expectedAvailable,
          expectedReserved: 0,
        });
      }
      if (available + reserved > data.initialStock) {
        violate('available plus reserved inventory exceeds initial stock', {
          available,
          reserved,
          initialStock: data.initialStock,
        });
      }
    }
  }

  const result = {
    runId: data.runId,
    customerId: data.customerId,
    productId: data.productId,
    initialStock: data.initialStock,
    burstSize: data.burstSize,
    persistedOrders: list.total,
    settleMs,
    allTerminal,
    completed,
    insufficientInventory: insufficient,
    paymentFailed,
    partiallyFailed,
    otherTerminal,
    paidSucceeded,
    expectedCompleted,
    expectedInsufficient,
    duplicateTrackingCodes,
    detailFailures,
    verifyViolations,
    inventory: inventory
      ? { availableQuantity: inventory.availableQuantity, reservedQuantity: inventory.reservedQuantity }
      : null,
    finishedAt: new Date().toISOString(),
  };
  console.log(`INVENTORY_RESULT ${JSON.stringify(result)}`);
  check(result, {
    'verify: all orders settled and inventory invariants hold': () =>
      allTerminal &&
      list.ok &&
      list.total === data.burstSize &&
      verifyViolations === 0 &&
      completed === expectedCompleted &&
      insufficient === expectedInsufficient,
  });
}
