# OrderFlow load tests (native k6)

Seven reproducible k6 scenarios covering API health, mixed traffic, capacity, spikes, idempotency, inventory concurrency and end-to-end order lifecycles. k6 is **not** an npm dependency; install the k6 binary separately.

## Prerequisites

- Docker infrastructure running (`npm run infra:up`) with PostgreSQL, Redis and RabbitMQ.
- Built backend (`npm run build --prefix backend`) and a **dedicated isolated target** (see [Isolation](#isolation-required)).
- k6 v2.x, for example on macOS: `brew install k6` (verified with `k6 v2.4.0`).
- No new application environment variables, no new tables/migrations, and no new npm dependencies are required by the suite.

## Environment arguments

Pass arguments with shell environment variables or k6's `-e` flag. Credentials are never hardcoded.

| Argument | Default | Used by | Meaning |
| --- | --- | --- | --- |
| `BASE_URL` | `http://localhost:3000/api/v1` | all | API base URL including `/api/v1` |
| `PHONE` | unset | all (setup) | Optional login phone. Must be supplied together with `PASSWORD`. |
| `PASSWORD` | unset | all (setup) | Optional password for `PHONE`. |
| `VUS` | scenario-specific | load, spike, idempotency, inventory, e2e | Load target VUs (`50`), spike baseline VUs (`10`), idempotency burst size (`100`), inventory burst size (`100`), e2e total orders (`4`). |
| `DURATION` | scenario-specific | smoke, load | Smoke loop duration (`30s`); load hold duration (`2m`). Other scenarios use fixed stage/poll timings. |
| `MAX_VUS` | scenario-specific | stress, spike | Stress maximum target VUs (`200`); spike peak VUs (`100`, at least `VUS`). |

Authentication happens once in `setup()` and the access token is reused by every VU. If `PHONE` and `PASSWORD` are omitted, setup signs up a unique customer through `POST /auth/signup`. If they are provided, setup logs in and, only when the phone is not registered yet, creates that account once. No credentials are logged or written by the scripts.

> The default `BASE_URL` is the development API. Only run the smoke check there if you accept that it creates test customers, products and orders. Run capacity/concurrency scenarios against an isolated instance only.

## Isolation (required)

Load tests create real customers, products, orders, payments, inventory reservations, shipments and outbox events through the public API. They never reset, truncate, seed-reset, flush, or modify credentials. Do not point non-smoke scenarios at the shared development database (`orderflow`), Redis DB `0`, or RabbitMQ vhost `/`.

This repository was validated against dedicated isolated resources (separate from both development and existing e2e fixtures):

| Resource | Isolated value used |
| --- | --- |
| PostgreSQL database | `orderflow_load` (created fresh, all migrations applied with `POSTGRES_DB=orderflow_load npm run prisma:deploy --prefix backend`) |
| Redis logical DB | `2` |
| RabbitMQ vhost | `orderflow-load` (permissions granted to the configured RabbitMQ user) |
| Isolated API process | `--all` on `PORT=3100` with `--` single-process workers |
| Metrics port | `9110` (`http://localhost:9110/metrics`) |

Prepare the isolated resources from the repository root using credentials exported from the root `.env` (never commit them):

```bash
# 1. Dedicated PostgreSQL database and migrations
docker exec orderflow-postgres psql -U "$POSTGRES_USER" -d postgres -c "CREATE DATABASE orderflow_load"
POSTGRES_DB=orderflow_load npm run prisma:deploy --prefix backend

# 2. Dedicated RabbitMQ vhost and permissions (management API)
curl -u "$RABBITMQ_USER:$RABBITMQ_PASSWORD" -X PUT \
  "http://localhost:15672/api/vhosts/orderflow-load" \
  -H 'content-type: application/json' -d '{}'
curl -u "$RABBITMQ_USER:$RABBITMQ_PASSWORD" -X PUT \
  "http://localhost:15672/api/permissions/orderflow-load/$RABBITMQ_USER" \
  -H 'content-type: application/json' \
  -d '{"configure":".*","write":".*","read":".*"}'

# 3. Build and start an isolated single-process API + workers instance on port 3100
npm run build --prefix backend
env PORT=3100 NODE_ENV=test \
  POSTGRES_DB=orderflow_load REDIS_DB=2 RABBITMQ_VHOST=orderflow-load \
  METRICS_PORT=9110 \
  ORDER_CREATE_RATE_LIMIT=10000 AUTH_LOGIN_RATE_LIMIT=500 AUTH_SIGNUP_RATE_LIMIT=500 \
  LOG_LEVEL=warn \
  npm run start --prefix backend -- --all
```

Why the rate-limit overrides? Production defaults (`ORDER_CREATE_RATE_LIMIT=30` per 60 s per client IP, auth limits 10/5 per minute) would reject a 100-VU burst with HTTP 429 before the tested behavior can run. The isolated instance raises these limits in its process environment only; **no application default or repository `.env` was changed**. The simulator defaults (80% success / 15% failure / 5% timeout), reconciliation delays and outbox/worker settings remain unchanged. HTTP 429 responses are never treated as success: load/stress/spike/e2e count them in `rate_limited_responses` separately from unexpected errors (review that counter in results), idempotency and inventory have explicit zero-rate-limit thresholds, and smoke counts any non-2xx including 429 as an unexpected failure.

No seed-data endpoint is called (and never with `clearExistingData: true`). Every scenario creates its own uniquely named customer, products and orders; previous runs' data does not need to be deleted. Never delete Docker volumes.

## Scenarios

Run from the repository root (or through the root npm scripts below). Scenarios read `BASE_URL`, `PHONE`, `PASSWORD`, `VUS`, `DURATION` and `MAX_VUS` as described above.

| Scenario | npm script | Default workload | What it verifies | Thresholds |
| --- | --- | --- | --- | --- |
| Smoke | `npm run test:load:smoke` | 1 VU for `30s` | API metadata, liveness/readiness, `GET /auth/me`, product list/detail, order creation and order detail structure (items, payment, `ORDER_CREATED` event) | `http_req_duration` p95 < 500 ms, p99 < 1000 ms; `unexpected_error_rate` < 1%; `checks` > 99% |
| Load | `npm run test:load:normal` | `VUS=50`, ramp `1m`, hold `DURATION=2m`, ramp down `1m` | Mixed read/write workload latency and error rate | HTTP p95/p99; unexpected errors < 1%; `order_acceptance_ms` p95 < 500 ms |
| Stress | `npm run test:load:stress` | `6m`: 10 -> 50 -> 100 -> 150 -> `MAX_VUS=200` VUs with holds, then ramp to 0 | Behavior and latency at and beyond expected capacity | HTTP p95/p99; unexpected errors < 1%; `order_acceptance_ms` p95 < 500 ms |
| Spike | `npm run test:load:spike` | `2m`: 20s baseline `VUS=10`, 10s ramp to `MAX_VUS=100`, 45s peak hold, 10s ramp down, 35s recovery | Recovery from a sudden 10x burst | HTTP p95/p99; unexpected errors < 1%; `order_acceptance_ms` p95 < 500 ms |
| Idempotency | `npm run test:load:idempotency` | 100 concurrent VUs (`VUS`) post the same payload with one shared `Idempotency-Key`; a verify VU starts after 5s | Exactly one 201 and 99 200 replays, all referencing one order; order lists total 1; one item/payment/`ORDER_CREATED` event; terminal order within 60s; same key with a different payload returns 409; conflict does not create a second order | HTTP p95/p99; unexpected errors < 1%; `idempotency_created==1`; `idempotency_replays==VUS-1`; `idempotency_rate_limited==0`; `idempotency_violations==0` |
| Inventory concurrency | `npm run test:load:inventory` | Dedicated `PHYSICAL` product with `initialInventoryQuantity=15`; 100 concurrent VUs (`VUS`) create quantity-1 orders with unique keys; verify VU starts after 10s and polls up to 90s | No oversell/undersell: settled outcomes match `min(paid, 15)` completed and the rest `INSUFFICIENT_INVENTORY`; payment failures classified separately; inventory API `availableQuantity == 15 - completed`, `reservedQuantity == 0`; no duplicate tracking codes; all orders terminal | HTTP p95/p99; unexpected errors < 1%; `inventory_orders_created==VUS`; `inventory_rate_limited==0`; `inventory_consistency_violations==0`; `inventory_unresolved_orders==0`; `order_acceptance_ms` p95 < 500 ms |
| End-to-end | `npm run test:load:e2e` | `VUS=4` orders cycling `DIGITAL`, `SUBSCRIPTION`, `PHYSICAL`, `MIXED`; each polls its own order every 1s up to 90s | Acceptance latency, payment processing latency (`paidAt`/`updatedAt` minus payment `createdAt`), order completion latency (`completedAt`/`updatedAt` minus order `createdAt`), outcome split (completed / failed / partial / unresolved), fulfillment artifacts for completed items | HTTP p95/p99; unexpected errors < 1%; `e2e_orders_created==VUS`; `e2e_order_violations==0`; `e2e_orders_unresolved==0`; `order_acceptance_ms` p95 < 500 ms; `order_completion_ms` p95 < 60000 ms |

### Mixed workload distribution (load, stress, spike)

Each iteration chooses one operation, then sleeps `0.5s`:

- 30% `POST /orders` (40% DIGITAL, 25% SUBSCRIPTION, 20% PHYSICAL, 15% MIXED with all three) using a fresh idempotency key
- 30% `GET /orders/:id` (70% recently created order, 30% seed order)
- 20% `GET /orders` (80% page 1, 20% page 2, `limit=20`)
- 10% product reads (70% `GET /products`, 30% `GET /products/:id`)
- 5% `GET /inventories`
- 5% `GET /payments`

Every scenario first creates a run-specific catalog through `POST /products`. Capacity scenarios create a PHYSICAL product with `initialInventoryQuantity=1000000`; the inventory scenario intentionally uses stock `15`.

### Metrics and response classification

Built-in k6 metrics (`http_req_duration`, `http_reqs`, `iterations`, `checks`) are supplemented with:

- `unexpected_error_rate` — Rate of non-2xx responses excluding explicitly handled expected outcomes: in helper-based scenarios (`load`, `stress`, `spike`, `idempotency`, `inventory`, `e2e`) 429s are tracked separately as rate limiting and the expected 409 conflict check is excluded in `idempotency`; `smoke` counts every non-2xx (including 429) as an unexpected failure.
- `rate_limited_responses` / `idempotency_rate_limited` / `inventory_rate_limited` — Counters for HTTP 429 in the scenarios that distinguish them. They are never counted as success; idempotency and inventory also enforce zero in their thresholds.
- `order_acceptance_ms` — Trend of order creation request time.
- `order_completion_ms`, `payment_processing_ms` — E2E Trends derived from server timestamps.
- `idempotency_created`, `idempotency_replays`, `idempotency_violations` — Idempotency Counters.
- `inventory_orders_created`, `inventory_consistency_violations`, `inventory_unresolved_orders` — Inventory Counters.
- `e2e_orders_created`, `e2e_orders_completed`, `e2e_orders_failed`, `e2e_orders_payment_failed`, `e2e_orders_partially_failed`, `e2e_orders_unresolved`, `e2e_order_violations`, `e2e_completion_success_rate`, `e2e_partial_failure_rate`, `e2e_unresolved_rate` — E2E outcome metrics.

Expected business outcomes are **not** counted as unexpected errors:

- Simulated payment decline/timeout: payment and order end `FAILED`; fulfillment items end `CANCELLED`. This is expected according to the deterministic simulator and is reported through outcome counters / SQL verification.
- Insufficient physical inventory: paid order with a single physical item ends `FAILED` with item failure reason `INSUFFICIENT_INVENTORY`; the HTTP creation request itself succeeded (201). Tracked as the expected losing side of inventory contention.
- HTTP 409 on the idempotency conflict probe is the required result. Besides that expected 409 and separately tracked 429s, any other non-2xx response is counted as an unexpected infrastructure/API error (and smoke treats 429 as an unexpected error as well).

Thresholds are defined in each scenario's k6 `options` and are never relaxed dynamically. A run exits non-zero when any threshold fails.

## Running

```bash
# Validate scripts without executing
k6 inspect load-tests/scenarios/smoke.js

# Smoke against the isolated instance
BASE_URL=http://localhost:3100/api/v1 npm run test:load:smoke

# Capacity scenarios (sequential, not concurrently)
BASE_URL=http://localhost:3100/api/v1 VUS=50 DURATION=2m npm run test:load:normal
BASE_URL=http://localhost:3100/api/v1 MAX_VUS=200 npm run test:load:stress
BASE_URL=http://localhost:3100/api/v1 VUS=10 MAX_VUS=100 npm run test:load:spike

# Consistency/flow scenarios
BASE_URL=http://localhost:3100/api/v1 npm run test:load:idempotency
BASE_URL=http://localhost:3100/api/v1 npm run test:load:inventory
BASE_URL=http://localhost:3100/api/v1 npm run test:load:e2e

# Optional: use an existing account and save a JSON summary outside version control
mkdir -p load-tests/results
BASE_URL=http://localhost:3100/api/v1 PHONE="09120000000" PASSWORD="..." \
  k6 run --summary-export load-tests/results/smoke-summary.json \
  load-tests/scenarios/smoke.js
```

k6 setup logs `IDEMPOTENCY_CONTEXT`, `INVENTORY_CONTEXT`, and `E2E_CONTEXT` lines with the run's customer/product identifiers for SQL verification. Capacity scenarios return their setup context in the k6 summary (`setup_data`). Summary exports include the ephemeral test access token and identifiers: keep them out of version control (`load-tests/results/` is gitignored) and delete them when done. Files under `load-tests/scenarios/` and `load-tests/helpers/` are not copied into any Docker image because image build contexts are `backend/` and `frontend-app/` only.

## Verifying database invariants (read-only SQL)

k6 cannot query PostgreSQL directly. After a run, verify invariants with read-only `SELECT` queries against the isolated database. Replace placeholders with IDs from the setup context/summary. Examples:

```sql
-- Idempotency run: one order, one payment, one item, one ORDER_CREATED event, one PAYMENT_REQUESTED event
SELECT count(*) AS orders FROM orders WHERE customer_id = '<customerId>';
SELECT count(*) AS order_created_events FROM order_events
WHERE order_id = '<orderId>' AND event_type = 'ORDER_CREATED';
SELECT count(*) AS payments FROM payments WHERE order_id = '<orderId>';
SELECT count(*) AS items FROM order_items WHERE order_id = '<orderId>';
SELECT count(*) AS payment_requested_outbox FROM outbox_events o
JOIN payments p ON p.id = o.aggregate_id
WHERE p.order_id = '<orderId>' AND o.event_type = 'PAYMENT_REQUESTED';

-- Inventory run: no negative inventory, no stuck reservation, shipment count matches completed orders
SELECT available_quantity, reserved_quantity
FROM inventories i JOIN products p ON p.id = i.product_id WHERE p.id = '<productId>';

SELECT r.status, count(*) AS reservations, COALESCE(sum(r.quantity), 0) AS units
FROM inventory_reservations r JOIN inventories i ON i.id = r.inventory_id
WHERE i.product_id = '<productId>' GROUP BY r.status;

SELECT s.tracking_code, count(*) FROM shipments s
JOIN order_items oi ON oi.id = s.order_item_id JOIN orders o ON o.id = oi.order_id
WHERE o.customer_id = '<customerId>' GROUP BY s.tracking_code HAVING count(*) > 1;

-- Run outcome breakdown (expected mix of COMPLETED/SUCCEEDED and FAILED outcomes)
SELECT o.status, pay.status AS payment_status, oi.status AS item_status,
       oi.failure_reason, count(*)
FROM orders o
JOIN payments pay ON pay.order_id = o.id
JOIN order_items oi ON oi.order_id = o.id
WHERE o.customer_id = '<customerId>'
GROUP BY 1, 2, 3, 4 ORDER BY 1, 2, 3, 4;

-- Queue drain / outbox leftovers for the run's payments and items
SELECT oe.status, oe.event_type, count(*)
FROM outbox_events oe
WHERE oe.aggregate_id IN (
  SELECT pay.id FROM payments pay JOIN orders o ON o.id = pay.order_id WHERE o.customer_id = '<customerId>'
  UNION
  SELECT oi.id FROM order_items oi JOIN orders o ON o.id = oi.order_id WHERE o.customer_id = '<customerId>'
)
GROUP BY 1, 2 ORDER BY 1, 2;
```

With the isolated database accessed through Docker: `docker exec orderflow-postgres psql -U "$POSTGRES_USER" -d orderflow_load -c "<query>"`.

Queue drain time can be derived from timestamps without modifying data:

```sql
WITH run_events AS (
  SELECT oe.published_at FROM outbox_events oe
  JOIN payments pay ON pay.id = oe.aggregate_id JOIN orders o ON o.id = pay.order_id
  WHERE o.customer_id = '<customerId>'
  UNION ALL
  SELECT oe.published_at FROM outbox_events oe
  JOIN order_items oi ON oi.id = oe.aggregate_id JOIN orders o ON o.id = oi.order_id
  WHERE o.customer_id = '<customerId>'
)
SELECT (SELECT max(created_at) FROM orders WHERE customer_id = '<customerId>') AS last_order_created,
       max(published_at) AS last_outbox_published,
       extract(epoch FROM (max(published_at) - (SELECT max(created_at) FROM orders WHERE customer_id = '<customerId>'))) AS outbox_drain_after_last_order_seconds
FROM run_events;
```

## Monitoring and observability

- Grafana: API Overview `http://localhost:3002/d/orderflow-api-overview`, RabbitMQ & Workers `http://localhost:3002/d/orderflow-rabbitmq-workers`, Business Operations `http://localhost:3002/d/orderflow-business-operations`, System Resources `http://localhost:3002/d/orderflow-system-resources`.
- Prometheus: `http://localhost:9090`; Jaeger: `http://localhost:16686` (when tracing is enabled).

In local monitoring mode Prometheus scrapes `host.docker.internal:9100` (the regular local `--all` process), not the isolated test instance on port `9110`. For an isolated run, collect application metrics directly from `http://localhost:9110/metrics` (for example with `curl`) and use SQL/DB timestamps for outbox/queue drain. The runtime Grafana dashboards still show RabbitMQ and Prometheus metrics; isolated-vhost queue panels are filtered by the `$vhost` variable (default `/`).

## Known limitations

- k6 has no PostgreSQL client; all invariants require the external read-only SQL checks above.
- Queue/outbox drain is not exposed as an HTTP endpoint; it is measured externally from `outbox_events` timestamps and `/metrics`, not inside a k6 threshold.
- The validated runs used one `--all` process sharing a single Prisma connection pool (`POSTGRES_POOL_MAX=10`) across API and workers, on the same machine as k6 and Docker infrastructure. Split worker containers or separate hosts will produce different capacity numbers.
- Expected payment outcomes are deterministic per `pay_<orderId>` reference; outcome mixes vary slightly between runs because order IDs are random.
- The default 100-VU idempotency/inventory bursts assume `ORDER_CREATE_RATE_LIMIT` is raised on the isolated target; with production defaults the rate-limit thresholds will fail by design.
- Summary exports contain an ephemeral access token; treat them as test artifacts and do not commit them.

## Validation report

Measured results for all seven scenarios, thresholds, SQL invariant checks and observed bottlenecks on the reference machine are recorded in [`docs/load-testing-report.md`](../docs/load-testing-report.md).
