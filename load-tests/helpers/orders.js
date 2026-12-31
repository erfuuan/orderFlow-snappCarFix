import http from 'k6/http';
import { BASE_URL } from '../config.js';
import { authHeaders, authenticate } from './auth.js';

export const TERMINAL_ORDER_STATUSES = ['COMPLETED', 'FAILED', 'PARTIALLY_FAILED', 'CANCELLED'];

const MAX_PAGES = 10;
const PAGE_LIMIT = 100;

export function uniqueId(prefix) {
  const random = Math.floor(Math.random() * 0xffffffff).toString(36);
  return `${prefix}-${Date.now().toString(36)}-${random}`;
}

export function safeJson(response) {
  try {
    return response.json();
  } catch {
    return null;
  }
}

export function isTerminalStatus(status) {
  return TERMINAL_ORDER_STATUSES.includes(status);
}

export function createProduct(token, payload) {
  const response = http.post(`${BASE_URL}/products`, JSON.stringify(payload), {
    headers: authHeaders(token),
    tags: { endpoint: 'create_product' },
  });
  if (response.status !== 201) {
    throw new Error(`product creation failed: HTTP ${response.status} ${response.body}`);
  }
  const product = safeJson(response);
  if (!product?.id) throw new Error(`product creation returned no id: ${response.body}`);
  return product;
}

export function createCatalog(token, runId, { physicalStock = 1_000_000 } = {}) {
  const digital = createProduct(token, {
    name: `load-${runId}-digital`,
    type: 'DIGITAL',
    price: '150000',
  });
  const subscription = createProduct(token, {
    name: `load-${runId}-subscription`,
    type: 'SUBSCRIPTION',
    price: '250000',
    subscriptionDurationDays: 30,
  });
  const physical = createProduct(token, {
    name: `load-${runId}-physical`,
    type: 'PHYSICAL',
    price: '350000',
    initialInventoryQuantity: physicalStock,
  });
  return { digital, subscription, physical };
}

export function createOrder(token, customerId, items, idempotencyKey, tags = {}) {
  return http.post(`${BASE_URL}/orders`, JSON.stringify({ customerId, items }), {
    headers: { ...authHeaders(token), 'Idempotency-Key': idempotencyKey },
    tags: { endpoint: 'create_order', ...tags },
  });
}

export function createSeedOrder(token, customerId, productId, runId) {
  const response = createOrder(
    token,
    customerId,
    [{ productId, quantity: 1 }],
    uniqueId(`seed-${runId}`),
    { purpose: 'seed' },
  );
  if (response.status !== 201) {
    throw new Error(`seed order creation failed: HTTP ${response.status} ${response.body}`);
  }
  const order = safeJson(response);
  if (!order?.id) throw new Error(`seed order creation returned no id: ${response.body}`);
  return order;
}

/** Collects all pages for one customer (up to 1000 orders, which covers every scenario). */
export function listCustomerOrders(token, customerId) {
  const orders = [];
  let total = 0;
  let status = 0;
  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const response = http.get(
      `${BASE_URL}/orders?customerId=${customerId}&limit=${PAGE_LIMIT}&page=${page}`,
      { headers: authHeaders(token), tags: { endpoint: 'list_orders' } },
    );
    status = response.status;
    if (response.status !== 200) return { ok: false, status, orders, total };
    const body = safeJson(response);
    if (!body || !Array.isArray(body.data)) return { ok: false, status, orders, total };
    orders.push(...body.data);
    total = body.meta?.total ?? orders.length;
    if (page >= (body.meta?.totalPages ?? 1)) break;
  }
  return { ok: true, status, orders, total };
}

export function getOrder(token, orderId) {
  return http.get(`${BASE_URL}/orders/${orderId}`, {
    headers: authHeaders(token),
    tags: { endpoint: 'get_order' },
  });
}

export function setupMixedWorkload() {
  const runId = uniqueId('run');
  const auth = authenticate();
  const products = createCatalog(auth.accessToken, runId);
  const seedOrder = createSeedOrder(auth.accessToken, auth.customer.id, products.digital.id, runId);
  return {
    runId,
    accessToken: auth.accessToken,
    customerId: auth.customer.id,
    products,
    seedOrderId: seedOrder.id,
  };
}

/**
 * One unit of the mixed read/write workload shared by load, stress and spike:
 *   30% create order (40% DIGITAL, 25% SUBSCRIPTION, 20% PHYSICAL, 15% MIXED)
 *   30% get order by id
 *   20% list orders (80% page 1, 20% page 2)
 *   10% product reads (70% list, 30% detail)
 *    5% list inventories
 *    5% list payments
 *
 * The caller adds think time. 429 responses are counted separately from unexpected errors.
 */
export function runMixedIteration(context, metrics, state) {
  const roll = Math.random();
  let response;

  if (roll < 0.30) {
    const { items, orderType } = pickOrderItems(context.products);
    const idempotencyKey = uniqueId(`load-${context.runId}`);
    const startedAt = Date.now();
    response = createOrder(context.accessToken, context.customerId, items, idempotencyKey, {
      order_type: orderType,
    });
    metrics.orderAcceptance.add(Date.now() - startedAt, { order_type: orderType });
    if (response.status === 201) {
      const created = safeJson(response);
      if (created?.id) state.orderIds.push(created.id);
    }
  } else if (roll < 0.60) {
    const fromState = state.orderIds.length > 0 && Math.random() < 0.7;
    const orderId = fromState
      ? state.orderIds[Math.floor(Math.random() * state.orderIds.length)]
      : context.seedOrderId;
    response = getOrder(context.accessToken, orderId);
  } else if (roll < 0.80) {
    const page = Math.random() < 0.8 ? 1 : 2;
    response = http.get(`${BASE_URL}/orders?limit=20&page=${page}`, {
      headers: authHeaders(context.accessToken),
      tags: { endpoint: 'list_orders' },
    });
  } else if (roll < 0.90) {
    if (Math.random() < 0.7) {
      response = http.get(`${BASE_URL}/products?limit=20&page=1`, {
        headers: authHeaders(context.accessToken),
        tags: { endpoint: 'list_products' },
      });
    } else {
      const products = [context.products.digital, context.products.subscription, context.products.physical];
      const product = products[Math.floor(Math.random() * products.length)];
      response = http.get(`${BASE_URL}/products/${product.id}`, {
        headers: authHeaders(context.accessToken),
        tags: { endpoint: 'get_product' },
      });
    }
  } else if (roll < 0.95) {
    response = http.get(`${BASE_URL}/inventories?limit=20&page=1`, {
      headers: authHeaders(context.accessToken),
      tags: { endpoint: 'list_inventories' },
    });
  } else {
    response = http.get(`${BASE_URL}/payments?limit=20&page=1`, {
      headers: authHeaders(context.accessToken),
      tags: { endpoint: 'list_payments' },
    });
  }

  classifyResponse(response, metrics);
  return response;
}

export function classifyResponse(response, metrics) {
  if (response.status === 429) {
    metrics.rateLimited.add(1);
    metrics.unexpectedErrorRate.add(false);
    return 'rate_limited';
  }
  const ok = response.status >= 200 && response.status < 300;
  metrics.unexpectedErrorRate.add(!ok);
  return ok ? 'ok' : 'unexpected_error';
}

function pickOrderItems(products) {
  const roll = Math.random();
  if (roll < 0.40) {
    return { items: [{ productId: products.digital.id, quantity: 1 }], orderType: 'DIGITAL' };
  }
  if (roll < 0.65) {
    return { items: [{ productId: products.subscription.id, quantity: 1 }], orderType: 'SUBSCRIPTION' };
  }
  if (roll < 0.85) {
    return { items: [{ productId: products.physical.id, quantity: 1 }], orderType: 'PHYSICAL' };
  }
  return {
    items: [
      { productId: products.digital.id, quantity: 1 },
      { productId: products.subscription.id, quantity: 1 },
      { productId: products.physical.id, quantity: 1 },
    ],
    orderType: 'MIXED',
  };
}
