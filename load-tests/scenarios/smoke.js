import http from 'k6/http';
import { check, sleep } from 'k6';
import { Rate } from 'k6/metrics';
import { BASE_URL, HTTP_THRESHOLDS, UNEXPECTED_ERROR_RATE, durationEnv } from '../config.js';
import { authenticate, authHeaders } from '../helpers/auth.js';
import { createCatalog, createOrder, safeJson, uniqueId } from '../helpers/orders.js';

const unexpectedErrorRate = new Rate('unexpected_error_rate');

export const options = {
  vus: 1,
  duration: durationEnv('DURATION', '30s'),
  thresholds: {
    ...HTTP_THRESHOLDS,
    unexpected_error_rate: [`rate<${UNEXPECTED_ERROR_RATE}`],
    checks: ['rate>0.99'],
  },
};

export function setup() {
  const runId = uniqueId('smoke');
  const auth = authenticate();
  const products = createCatalog(auth.accessToken, runId, { physicalStock: 100 });
  return {
    runId,
    accessToken: auth.accessToken,
    customerId: auth.customer.id,
    product: products.digital,
  };
}

function record(response) {
  const ok = response.status >= 200 && response.status < 300 && response.status !== 429;
  unexpectedErrorRate.add(!ok);
  return response;
}

export default function (data) {
  const headers = authHeaders(data.accessToken);

  const info = record(http.get(`${BASE_URL}`, { tags: { endpoint: 'api_info' } }));
  check(info, {
    'api info returns 200': (r) => r.status === 200,
    'api info has service metadata': (r) => {
      const body = safeJson(r);
      return body?.name === 'orderflow' && typeof body?.version === 'string' && typeof body?.mode === 'object';
    },
  });

  const live = record(http.get(`${BASE_URL}/health/live`, { tags: { endpoint: 'health_live' } }));
  check(live, {
    'liveness returns 200 with status ok': (r) => r.status === 200 && safeJson(r)?.status === 'ok',
  });

  const ready = record(http.get(`${BASE_URL}/health/ready`, { tags: { endpoint: 'health_ready' } }));
  check(ready, {
    'readiness returns 200 with all dependencies up': (r) => {
      const body = safeJson(r);
      return (
        r.status === 200 &&
        body?.status === 'ok' &&
        body?.checks?.postgres === 'up' &&
        body?.checks?.redis === 'up' &&
        body?.checks?.rabbitmq === 'up'
      );
    },
  });

  const me = record(http.get(`${BASE_URL}/auth/me`, { headers, tags: { endpoint: 'auth_me' } }));
  check(me, {
    'authenticated customer is returned': (r) => {
      const body = safeJson(r);
      return r.status === 200 && body?.id === data.customerId && typeof body?.phone === 'string';
    },
  });

  const products = record(
    http.get(`${BASE_URL}/products?limit=5&status=ACTIVE`, { headers, tags: { endpoint: 'list_products' } }),
  );
  check(products, {
    'product list returns valid structure': (r) => {
      const body = safeJson(r);
      return (
        r.status === 200 &&
        Array.isArray(body?.data) &&
        body.data.length > 0 &&
        typeof body?.meta?.total === 'number' &&
        typeof body.data[0]?.id === 'string' &&
        typeof body.data[0]?.price === 'string'
      );
    },
  });

  const product = record(
    http.get(`${BASE_URL}/products/${data.product.id}`, { headers, tags: { endpoint: 'get_product' } }),
  );
  check(product, {
    'product detail matches created product': (r) => {
      const body = safeJson(r);
      return r.status === 200 && body?.id === data.product.id && body?.type === 'DIGITAL' && body?.status === 'ACTIVE';
    },
  });

  const createResponse = record(
    createOrder(
      data.accessToken,
      data.customerId,
      [{ productId: data.product.id, quantity: 1 }],
      uniqueId(`smoke-${data.runId}`),
      { purpose: 'smoke' },
    ),
  );
  const created = safeJson(createResponse);
  check(createResponse, {
    'order creation returns 201 with valid structure': (r) => {
      const body = safeJson(r);
      return (
        r.status === 201 &&
        typeof body?.id === 'string' &&
        body?.customerId === data.customerId &&
        body?.status === 'PENDING' &&
        body?.paymentStatus === 'PENDING' &&
        body?.totalAmount === data.product.price
      );
    },
  });

  if (typeof created?.id === 'string') {
    const detailResponse = record(
      http.get(`${BASE_URL}/orders/${created.id}`, { headers, tags: { endpoint: 'get_order' } }),
    );
    check(detailResponse, {
      'order retrieval returns matching order with payment and events': (r) => {
        const body = safeJson(r);
        return (
          r.status === 200 &&
          body?.id === created.id &&
          body?.customerId === data.customerId &&
          Array.isArray(body?.items) &&
          body.items.length === 1 &&
          body.items[0]?.productId === data.product.id &&
          body.items[0]?.quantity === 1 &&
          body?.payment?.orderId === created.id &&
          Array.isArray(body?.events) &&
          body.events.some((event) => event.eventType === 'ORDER_CREATED')
        );
      },
    });
  }

  sleep(1.1);
}
