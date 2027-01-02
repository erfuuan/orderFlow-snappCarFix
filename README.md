<div align="center">

<img src="logo.png" alt="Snapp CarFix logo" width="220" />

# OrderFlow

**Distributed Order Processing System**

Built for the Snapp CarFix technical assignment

<p>
  <img alt="Node.js" src="https://img.shields.io/badge/Node.js-22%2B-5FA04E?style=for-the-badge&logo=nodedotjs&logoColor=white" />
  <img alt="NestJS" src="https://img.shields.io/badge/NestJS-12-E0234E?style=for-the-badge&logo=nestjs&logoColor=white" />
  <img alt="TypeScript" src="https://img.shields.io/badge/TypeScript-6-3178C6?style=for-the-badge&logo=typescript&logoColor=white" />
</p>
<p>
  <img alt="PostgreSQL" src="https://img.shields.io/badge/PostgreSQL-16-4169E1?style=for-the-badge&logo=postgresql&logoColor=white" />
  <img alt="Redis" src="https://img.shields.io/badge/Redis-7.4-DC382D?style=for-the-badge&logo=redis&logoColor=white" />
  <img alt="RabbitMQ" src="https://img.shields.io/badge/RabbitMQ-4-FF6600?style=for-the-badge&logo=rabbitmq&logoColor=white" />
</p>
<p>
  <img alt="Docker" src="https://img.shields.io/badge/Docker-Compose-2496ED?style=for-the-badge&logo=docker&logoColor=white" />
  <img alt="OpenTelemetry" src="https://img.shields.io/badge/OpenTelemetry-OTLP-7B5EA7?style=for-the-badge&logo=opentelemetry&logoColor=white" />
  <img alt="Prometheus" src="https://img.shields.io/badge/Prometheus-Metrics-E6522C?style=for-the-badge&logo=prometheus&logoColor=white" />
  <img alt="Grafana" src="https://img.shields.io/badge/Grafana-Dashboards-F46800?style=for-the-badge&logo=grafana&logoColor=white" />
  <img alt="Jaeger" src="https://img.shields.io/badge/Jaeger-Tracing-17B8BE?style=for-the-badge&logo=jaegertracing&logoColor=white" />
</p>

[Quick Start](#quick-start--installation) · [Architecture](#system-architecture)

</div>

## Overview

OrderFlow is a NestJS modular monolith for asynchronous orders with independently scalable workers: DIGITAL grants access, SUBSCRIPTION activates or extends subscriptions, and PHYSICAL reserves inventory and creates shipments. PostgreSQL is authoritative; RabbitMQ provides at-least-once delivery; Redis supports locking, caching and rate limiting. Prisma handles database access. An optional Next.js dashboard demonstrates the workflow.

## Quick Start & Installation

Run from the repository root. Requires Node.js 22.22.3 and Docker Compose v2. `infra:init` prepares local configuration and resources. Keep private `.env` files out of Git.

### Method 1 — Local applications, Docker infrastructure

```bash
npm run infra:init
```

The backend startup selects local monitoring automatically. Run:

```bash
npm run install:all
npm run infra:up
# Optional demo data
npm run seed
```

Start in separate terminals:

```bash
npm run dev:backend -- --all
npm run dev:frontend-app
```

`predev:backend` and `preseed` automatically run `npm run migrate:deploy` (`prisma migrate deploy`) before backend startup and seeding. Migrations can also be applied explicitly with `npm run migrate:deploy`. Seeding is idempotent and preserves existing stock.

### Method 2 — Fully Dockerized applications

```bash
npm run infra:init
```

The application startup selects Docker monitoring automatically. Run:

```bash
npm run infra:up
test -f backend/.env || cp backend/.env.example backend/.env
test -f frontend-app/.env || cp frontend-app/.env.example frontend-app/.env
docker compose -f deploy/apps/docker-compose.yml --profile setup run --rm migrate
# Optional demo data
docker compose -f deploy/apps/docker-compose.yml --profile setup run --rm migrate npx prisma db seed
npm run app:up
```

The default deployment runs the API, unified worker and frontend containers on `orderflow-network`. Independent worker definitions are available in `deploy/apps/docker-compose.yml`. Do not enable both layouts simultaneously.

Both application startup commands select the corresponding monitoring mode. If monitoring is running, its mode is updated; if it is stopped, it stays stopped. Start monitoring separately with `npm run monitoring:up`. That command and `npm run monitoring:restart` retain the selected mode. `npm run monitoring:down` stops the containers while retaining their configuration and named volumes. No `.env` edit is needed when switching between local and Docker execution.

Manage application containers with `npm run app:status` to view their status, `npm run app:logs` to follow logs from the last 100 lines, and `npm run app:restart` to restart them.

### Service URLs

| Service | URL |
| --- | --- |
| Dashboard | http://localhost:3001 |
| Swagger | http://localhost:3000/api/v1/docs-swagger |
| Scalar | http://localhost:3000/api/v1/docs-scalar |
| Readiness | http://localhost:3000/api/v1/health/ready |
| RabbitMQ management | http://localhost:15672 |
| Prometheus | http://localhost:9090 |
| Grafana | http://localhost:3002 |
| Grafana – OrderFlow Dashboards | http://localhost:3002/dashboards/f/orderflow/ |
| Jaeger | http://localhost:16686 |

PostgreSQL, Redis and RabbitMQ use ports 5432, 6379 and 5672. Credentials come from `.env`. Sign up through the dashboard or configure `DEMO_CUSTOMER_PHONE` and `DEMO_CUSTOMER_PASSWORD` before seeding.

### Stop services

Stop local processes with Ctrl+C. For Docker services:

```bash
npm run app:down
npm run monitoring:down
npm run infra:down
```

These commands preserve named data volumes. Do not reset existing databases. Databases with the previous incremental migration history require a reviewed reconciliation before applying the consolidated migration.

## Seed Data API

The API can generate demo data asynchronously (public endpoints, no auth).

- `POST /api/v1/seed-data` — start generation (`202 Accepted`). Returns `409` if a run is already in progress and is rate limited (3 requests / 60s per IP).

- `GET /api/v1/seed-data/status` — check current run/result status.

Request body (optional JSON; defaults shown):

| Field | Default | Limits / notes |
| --- | ---: | --- |
| `customers` (`customerCount` alias) | 100 | 1-100 |
| `products` (`productCount` alias) | 40 | 3-40 |
| `orders` (`orderCount` alias) | 300 | 1-300 |
| `clearExistingData` | `false` | Destructive reset (see warning) |

```bash
curl -X POST http://localhost:3000/api/v1/seed-data   -H 'Content-Type: application/json' \
  -d '{"customers":10,"products":6,"orders":20}'
curl http://localhost:3000/api/v1/seed-data/status
```

**Warning:** `clearExistingData: true` is destructive (deletes existing customers/products/orders and related records). It is only accepted from loopback and requires `X-Confirm-Reset: true`; do not use it on data you need to keep.

## API Documentation

Import the [Postman collection](orderflow.postman_collection.json) or open Swagger/Scalar above. Sign up or use a seeded demo account. Create orders with Bearer authentication, `Idempotency-Key` and items; the customer ID comes from the authenticated token. New orders return 201, identical replays 200, conflicting keys 409. Poll order detail for payment, items, shipments and event history. Eligible retries return 202. Orders support filtering and pagination.

## System Architecture

One backend build supports HTTP, outbox, payment, three fulfillment processors and recovery. The API commits order data and publication intent together, then returns immediately. Workers process payment before fulfillment; PostgreSQL determines ownership and final state.

```mermaid
flowchart LR
  Client[Dashboard / Postman] --> API[NestJS HTTP API]
  API --> PG[(PostgreSQL)]
  API --> Redis[(Redis)]
  PG --> Outbox[Outbox relay]
  Outbox --> MQ[(RabbitMQ)]
  MQ --> Pay[Payment worker]
  MQ --> Digital[Digital worker]
  MQ --> Sub[Subscription worker]
  MQ --> Physical[Physical worker]
  Pay --> PG
  Digital --> PG
  Sub --> PG
  Physical --> PG
  Recovery[Recovery worker] --> PG
  Recovery --> MQ
  API --> Telemetry[Metrics and traces]
```

See [architecture notes](docs/architecture.md) for detailed sequence diagrams, recovery flows and design decisions.

## Database Design

[Prisma schema](backend/src/database/schema.prisma) · [SQL migrations](backend/src/database/migrations/)

```mermaid
erDiagram
  CUSTOMER ||--o{ ORDER : places
  CUSTOMER ||--o{ SUBSCRIPTION : owns
  PRODUCT ||--o{ ORDER_ITEM : purchased
  PRODUCT ||--o| INVENTORY : has
  ORDER ||--|{ ORDER_ITEM : contains
  ORDER ||--|| PAYMENT : has
  ORDER ||--o{ ORDER_EVENT : records
  ORDER_ITEM ||--o| DIGITAL_ENTITLEMENT : grants
  ORDER_ITEM ||--o| SUBSCRIPTION_ACTIVATION : activates
  ORDER_ITEM ||--o| INVENTORY_RESERVATION : reserves
  ORDER_ITEM ||--o| SHIPMENT : ships
  SUBSCRIPTION ||--o{ SUBSCRIPTION_ACTIVATION : history
  INVENTORY ||--o{ INVENTORY_RESERVATION : holds
  OUTBOX_EVENT {
    uuid id PK
    uuid event_id UK
  }
  PROCESSED_MESSAGE {
    uuid id PK
    string consumer_name
    string message_id
  }
```

UUIDs identify business rows; foreign keys preserve history. Money uses BIGINT whole Toman values, exposed as integer strings. CHECK constraints protect quantities, balances, line totals and lease state. Unique constraints enforce one payment per order, one fulfillment artifact per item, one subscription per customer/product, and one processed message per consumer/message ID. Order and item status indexes support listing, aggregation and recovery; outbox retry indexes support relay claims. See [database details](docs/architecture.md#database).

## Order Lifecycle

`PENDING → PAYMENT_PROCESSING → PAID → PROCESSING → COMPLETED`. Declined payments fail the order; timeouts require reconciliation. Mixed terminal fulfillment outcomes produce `PARTIALLY_FAILED`. Eligible paid failed items can be retried without another charge; only unpaid, unstarted orders can be cancelled. Successful effects are retained.

```mermaid
sequenceDiagram
  participant C as Client
  participant A as Orders API
  participant D as PostgreSQL
  participant O as Outbox relay
  participant Q as RabbitMQ
  participant P as Payment worker
  C->>A: POST order + Idempotency-Key
  A->>D: Transaction: snapshots, payment, history, outbox
  D-->>A: COMMIT
  A-->>C: 201 order ID and current status
  O->>D: Claim outbox lease
  O->>Q: Persistent publish + confirm
  Q->>P: payment.requested
  P->>D: Claim payment token/lease
  P->>P: Simulate charge or reconcile timeout
  P->>D: Finalize once; create fulfillment outbox rows
  P-->>Q: ACK after durable outcome
```

## SQL & Concurrency Engineering

Implementation-equivalent SQL/pseudocode, not verbatim executable statements. PostgreSQL is authoritative. Lock order: Order → Payment → Item → inventory/reservation/shipment. Multi-item operations lock sorted IDs; outbox batches use `SKIP LOCKED`.

### 1. Idempotent order creation

[OrdersService](backend/src/modules/orders/orders.service.ts) — unique customer/key plus request hash prevents duplicate orders.

```text
requestHash = SHA256(customerId + items sorted by productId with quantities)
existing = SELECT order WHERE (customer_id, idempotency_key) = (customerId, key)
if existing: return replay when hash matches; otherwise HTTP 409
BEGIN
  validate customer; load active products; calculate BIGINT price snapshots and total
  INSERT orders(..., idempotency_key, request_hash, status='PENDING')
  INSERT order_items(...snapshots...)
  INSERT payments(..., reference='pay_' + orderId, status='PENDING')
  INSERT order_events(...ORDER_CREATED...)
  INSERT outbox_events(...PAYMENT_REQUESTED...)
COMMIT
on UNIQUE(customer_id, idempotency_key) conflict: roll back, load winner,
  return replay if hash matches, otherwise HTTP 409
```

On a uniqueness conflict, roll back and read the winner. Identical requests replay; different payloads return 409. Outbox and order data commit together.

### 2. Concurrent physical inventory reservation

[InventoriesService](backend/src/modules/inventories/inventories.service.ts) — conditional stock update prevents overselling.

```sql
-- Executed as a conditional update within the fulfillment transaction.
UPDATE inventories
SET available_quantity = available_quantity - $quantity,
    reserved_quantity = reserved_quantity + $quantity,
    updated_at = NOW()
WHERE product_id = $productId
  AND available_quantity >= $quantity
RETURNING *;
```

```sql
-- Confirmation: update the RESERVED reservation to CONFIRMED, then:
UPDATE inventories
SET reserved_quantity = reserved_quantity - $quantity, updated_at = NOW()
WHERE id = $inventoryId AND reserved_quantity >= $quantity RETURNING *;
-- Release of a historical RESERVED reservation: update it to RELEASED, then:
UPDATE inventories
SET available_quantity = available_quantity + $quantity,
    reserved_quantity = reserved_quantity - $quantity, updated_at = NOW()
WHERE id = $inventoryId AND reserved_quantity >= $quantity RETURNING *;
```

Zero rows means insufficient stock. Reservation, shipment, confirmation and item completion share a transaction. Reservation status guards prevent double release; confirmed stock is never released.

### 3. Safe item claim and completion

[FulfillmentService](backend/src/modules/fulfillment/fulfillment.service.ts) — conditional claims and ownership tokens reject duplicate or stale workers.

```sql
-- Inside claim transaction after Order → Payment → Item locks and payment validation.
UPDATE order_items
SET status = 'PROCESSING', attempts = attempts + 1,
    processing_token = gen_random_uuid(),
    processing_expires_at = NOW() + ($leaseMs * INTERVAL '1 millisecond'),
    next_retry_at = NULL, updated_at = NOW()
WHERE id = $itemId AND order_id = $orderId AND product_type = $type
  AND status = 'PENDING' AND attempts = $expectedAttempts
  AND attempts < max_attempts
RETURNING *;
-- Inside the later effect transaction, after the same parent-first locks.
UPDATE order_items
SET status = 'COMPLETED', completed_at = NOW(),
    processing_token = NULL, processing_expires_at = NULL,
    next_retry_at = NULL, failure_reason = NULL, updated_at = NOW()
WHERE id = $itemId AND status = 'PROCESSING'
  AND processing_token = $ownedToken AND processing_expires_at > NOW();
```

Effects, completion, events, finalization and processed-message insertion commit together. Zero updated rows on completion rolls back the effect. Recovery handles expired leases and due retries.

### 4. Final order status update

[OrderFinalizationService](backend/src/modules/orders/order-finalization.service.ts) — parent lock serializes concurrent item completions under READ COMMITTED.

```text
-- Implementation-equivalent pseudocode; one READ COMMITTED transaction already
-- holds the parent Order lock before completing an item.
BEGIN
  SELECT id, status, failure_reason, completed_at FROM orders
    WHERE id = :orderId FOR UPDATE;
  SELECT status FROM payments WHERE order_id = :orderId FOR UPDATE;
  if payment.status != SUCCEEDED: return unchanged
  SELECT status, COUNT(*) FROM order_items WHERE order_id = :orderId GROUP BY status;
  if no items: return unchanged
  if any nonterminal item:
    next = PAID when all PENDING and fulfillment has never started; else PROCESSING
  else if all COMPLETED: next = COMPLETED
  else if completed > 0 and any FAILED/CANCELLED: next = PARTIALLY_FAILED
  else: next = FAILED
  if current is terminal: return unchanged (manual retry explicitly reopens separately)
  if current == PROCESSING and next == PAID: return unchanged
  if next != current:
    UPDATE orders SET status = next,
      completed_at = (new Date() if next == COMPLETED else previous completed_at),
      failure_reason = (existing reason or 'one or more order items failed'
                        if next in [FAILED, PARTIALLY_FAILED]
                        else NULL if next == COMPLETED else previous reason)
      WHERE id = :orderId;
    if next in [COMPLETED, PARTIALLY_FAILED, FAILED]\:
      INSERT INTO order_events(...terminal event, previous_status, new_status...);
COMMIT
```

The next transaction sees previously committed item state. Terminal events and item effects commit atomically; manual retry explicitly reopens eligible orders.

## Messaging & Reliability

- Durable quorum work, retry and dead-letter queues; topic exchange `orderflow.events`, direct retry/DLX exchanges, vhost `/`.
- Transactional outbox, persistent mandatory publishing and publisher confirms prevent silent publication loss. Consumers ACK after durable outcomes or confirmed retry/DLQ transfer.
- Stable message IDs, unique effect records, attempt generations and SQL leases handle duplicate, delayed and out-of-order deliveries, including crashes after commit before ACK.
- Payment timeouts are reconciled by stable reference; unresolved outcomes require operator attention. Recovery schedules replacement outbox events transactionally. Business and transport retries are bounded separately.
- Graceful shutdown stops new claims and allows in-flight work to finish within configured timeouts. Retry and cancellation use parent-first locks.
- Redis short locks are supplementary; SQL claims remain authoritative on Redis failure. Dashboard caching uses a randomized 60–180 second TTL. Order rate limiting fails open on Redis outage; authentication fails closed with 503.

## Worker Modes & Observability

`npm run dev:backend -- --all` runs API and workers; `--backend` runs only the API (default); `--worker` runs all workers without HTTP. Individual flags: `--worker-payment`, `--worker-digital`, `--worker-subscription`, `--worker-physical`, `--worker-outbox`, `--worker-recovery`. Individual flags can be combined; the three aggregate modes are mutually exclusive. Keep outbox and recovery running. Physical recovery requires `PHYSICAL_RECOVERY_ENABLED=true`.

Pino logs, Prometheus metrics, Grafana dashboards, OpenTelemetry/Jaeger traces and health endpoints expose failures. Monitoring is optional. Local processes are discovered automatically; Docker defaults to unified workers. For independent Docker workers, set `MONITORING_WORKER_MODE=independent` and `MONITORING_WORKER_SERVICES` to the enabled service names, then recreate Prometheus. See `.env.example` for configuration.

## Testing

```bash
npm run test
npm run test:e2e
npm run test:load -- smoke
npm run test:load -- stress
```

Use disposable infrastructure for E2E; load tests require k6. See [load testing guide](load-tests/README.md).

Previous verification: 311 unit and 182 E2E tests passed. Both builds, lint and typecheck passed; subsequent dependency audits found zero vulnerabilities. Full regression has not been reconfirmed for the latest configuration revision.

Local stress testing (Apple M4, 24 GB RAM, unified backend, up to 200 VUs) reported 179.87 HTTP requests/s, p95 294.49 ms, p99 503.59 ms and 0% unexpected errors; outbox drain took 169.15 seconds. Concurrent idempotency and inventory tests produced one order for 100 identical requests and no overselling (15 units, 100 buyers). Earlier normal runs exceeded error thresholds during infrastructure restarts. These are local observations, not production capacity claims.

Failure checks covered PostgreSQL, Redis and RabbitMQ outages, duplicate delivery, worker termination, graceful shutdown and lease recovery.

## Assumptions & Limitations

- **Payment scope:** Payment, shipping and SMS are simulated. Wallet management, financial ledgers and automated refunds are intentionally excluded from the MVP to prioritize distributed order processing, concurrency correctness and failure recovery.
- **Partial failure policy:** Successful fulfillment effects are retained. Eligible failed items can be retried without additional charges. No external exactly-once payment guarantee is provided.
- **Shared evaluation:** order creation uses the authenticated customer; other shared dashboard resources have no customer-level authorization or full RBAC. Public seed endpoints, logged OTPs and localStorage JWTs are not production-safe. Redis data loss may restore version-zero JWT validity.
- **Exhausted** payment/outbox retries and DLQ replay require operator intervention. Recovery may emit redundant messages; SQL deduplicates effects. Outbox throughput and database pool contention limit capacity.
- **PostgreSQL** outage returned HTTP 500 for `/auth/me` in failure testing. Cached dashboard data may lag; telemetry is best-effort.
- **Fresh databases** are the supported evaluation path; older migration histories require reviewed reconciliation.

See [architecture documentation](docs/architecture.md) for detailed design rationale, trade-offs, constraints and recovery flows.
