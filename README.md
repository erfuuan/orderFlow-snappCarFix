<div align="center">

<img src="logo.png" alt="Snapp CarFix logo" width="220" />

# OrderFlow

**Distributed Order Processing System**

Built for the Snapp CarFix technical assignment

![Node.js](https://img.shields.io/badge/Node.js-22%2B-339933?logo=nodedotjs&logoColor=white)
![NestJS](https://img.shields.io/badge/NestJS-12-E0234E?logo=nestjs&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-6-3178C6?logo=typescript&logoColor=white)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL-16-4169E1?logo=postgresql&logoColor=white)
![Redis](https://img.shields.io/badge/Redis-7.4-DC382D?logo=redis&logoColor=white)
![RabbitMQ](https://img.shields.io/badge/RabbitMQ-4-FF6600?logo=rabbitmq&logoColor=white)

[Quick Start](#quick-start--installation) · [Process Modes](#process-modes--configuration) · [Architecture](#system-architecture)

</div>

## Project Overview

OrderFlow is a NestJS modular monolith for asynchronous order processing. One backend codebase supports an HTTP API, a unified worker process, or independently scalable workers.

- **DIGITAL:** grant an entitlement.
- **SUBSCRIPTION:** activate or extend a subscription.
- **PHYSICAL:** reserve inventory and create a shipment.

Orders are persisted before asynchronous payment and fulfillment. PostgreSQL is the source of truth; RabbitMQ provides at-least-once delivery; Redis provides supplementary locking, caching and rate limiting. Successful item effects are retained on partial failure. Eligible paid failed items can be retried without another charge.

The optional Next.js dashboard provides a Persian RTL interface for evaluating the workflows.

## Technology Stack

Node.js 22, TypeScript, NestJS (Express), PostgreSQL 16, Prisma, Redis 7.4, RabbitMQ 4, Next.js, Vitest, k6, Docker Compose, Pino, Prometheus, Grafana, OpenTelemetry and Jaeger.

## Quick Start & Installation

Run commands from the repository root. Node.js 22.22.3 and Docker Compose v2 are required for the npm-based setup commands. Configuration is read from `.env`; `infra:init` prepares local configuration and resources. Use the supplied `.env.example` only for controlled local evaluation.

### Method 1 — Local applications, Docker infrastructure

Set `MONITORING_MODE=local` in `.env` after initialization.

```bash
npm run infra:init
npm run install:all
npm run infra:up
npm run monitoring:up
npm run seed
```

Start the applications in separate terminals:

```bash
npm run dev:backend -- --all
npm run dev:frontend-app
```

The development migration preflight runs before root `seed` and `dev:backend` commands. Seed is idempotent and does not reset existing stock. The API-only default does not process queued orders until workers are started.

### Method 2 — Fully Dockerized applications

```bash
npm run infra:init
npm run infra:up
```

Set `MONITORING_MODE=docker` in `.env` for the default unified worker deployment. Build the application images, apply the consolidated migration and run the optional seed before starting the application services. Use the initialization commands supported by the final backend Dockerfile (see verification note below).

```bash
npm run monitoring:up
npm run app:up
```

The default application deployment contains three long-running containers: `backend`, `worker` (`--worker`) and the frontend. The six independent worker definitions remain commented in `deploy/apps/docker-compose.yml` for testing and scaling. Do not enable both worker layouts simultaneously. All three Compose projects share `orderflow-network`.

**Setup verification note:** the final Docker migration/seed command syntax was not present in the supplied README snapshot; confirm it against the current Dockerfile before using this section for a fresh installation.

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

## System Architecture

OrderFlow is a modular monolith: one NestJS build hosts an API, outbox relay, payment worker, three fulfillment workers and recovery. Role flags run these independently so each can scale without splitting the data model or inventing cross-service transactions. `OrdersModule` owns orders and finalization; `PaymentsModule` owns payment claims and simulation; `DigitalModule`, `SubscriptionsModule` and `PhysicalModule` own their distinct effects; `FulfillmentModule` owns shared item claims and recovery. `infrastructure/` owns PostgreSQL, Redis, RabbitMQ, outbox and observability.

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

The API commits the order, payment, initial event and outbox event together, then returns without waiting for payment. The relay publishes later. PostgreSQL alone decides ownership, inventory and final status. Redis reduces contention and caches a dashboard query. The broker transports requests and can redeliver them. More detailed sequence and state diagrams are in [docs/architecture.md](docs/architecture.md).

## Database Design & ERD

The Prisma model is [backend/src/database/schema.prisma](backend/src/database/schema.prisma); the consolidated SQL migration are under [backend/src/database/migrations/](backend/src/database/migrations/). UUID primary keys identify business rows. Foreign keys use `RESTRICT` or `NO ACTION` so history is not silently deleted. The migration history is applied with `prisma migrate deploy`; seed operations are idempotent and do not reset stock. Fresh-database migration and repeat seeding passed in isolated verification.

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

| Entity or group | Ownership and correctness rule |
| --- | --- |
| `customers`, `products` | Catalog and demo identity; products carry type, price, optional duration/metadata; physical products have one inventory row. |
| `orders`, `order_items` | Customer order with immutable item snapshots of product type/price/duration and item status; `UNIQUE(customer_id, idempotency_key)` plus request hash. |
| `payments` | One row per order and unique reference; status, amount, attempts, processing token, lease and retry time. |
| `inventories`, `inventory_reservations`, `shipments` | One inventory per physical product; one reservation and one shipment per item; conditional stock writes. |
| `digital_entitlements` | One unique grant per item; customer and product identities persisted. |
| `subscriptions`, `subscription_activations` | Unique current subscription per customer/product; one immutable activation per purchased item. |
| `order_events` | Append-only order/item state history; composite item/order foreign key prevents cross-order events. |
| `outbox_events`, `processed_messages` | Durable pending publications (linked by aggregate ID in the envelope, without a business foreign key) and per-consumer message deduplication. |

All monetary columns are PostgreSQL `BIGINT` whole Toman values; API amounts are integer strings. The server multiplies price and quantity with integer arithmetic. CHECK constraints protect non-negative prices, amounts and inventory, positive quantities, exact item line totals, status-dependent lease/attempt fields and valid subscription periods. Important indexes cover `(customer_id, created_at)` and `(status, created_at)` for order lists; `(order_id, status)` for item aggregation; `(status, processing_expires_at)` and `(status, next_retry_at)` for recovery; `(inventory_id, status)` for reservations; `(status, paid_at)` for payment reports; and `(status, next_retry_at)` for outbox claims. `processed_messages` has `UNIQUE(consumer_name, message_id)` and each fulfillment artifact has a unique `order_item_id`. See [architecture database details](docs/architecture.md#database) for the complete constraints and index rationale.

## Order Lifecycle & Sequence Diagrams

An order can move `PENDING → PAYMENT_PROCESSING → PAID → PROCESSING → COMPLETED`; a payment decline ends in `FAILED`, mixed terminal item outcomes end in `PARTIALLY_FAILED`, and an unpaid unstarted order may be `CANCELLED`. Payment timeout remains under reconciliation rather than being declared failed without an authoritative result. Each item moves `PENDING → PROCESSING → COMPLETED`, or to `RETRY_PENDING`/`FAILED`; manual retry may reopen an eligible failed paid item. Completion requires every item to be completed.

```mermaid
stateDiagram-v2
  [*] --> PENDING
  PENDING --> PAYMENT_PROCESSING: payment claimed
  PENDING --> CANCELLED: eligible cancellation
  PAYMENT_PROCESSING --> PAID: payment succeeded
  PAYMENT_PROCESSING --> FAILED: payment declined
  PAYMENT_PROCESSING --> PAYMENT_PROCESSING: timeout / reconcile
  PAID --> PROCESSING: first item claimed
  PROCESSING --> COMPLETED: all items completed
  PROCESSING --> PARTIALLY_FAILED: terminal mixed results
  PROCESSING --> FAILED: no item completed
  PARTIALLY_FAILED --> PROCESSING: eligible manual retry
  FAILED --> PROCESSING: paid failed-item retry
```

### Asynchronous order and payment sequence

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

### Fulfillment routing and recovery

```mermaid
flowchart LR
  Paid[Successful payment] --> O[Transactional outbox]
  O --> Q[(RabbitMQ topic exchange)]
  Q --> D[Digital: entitlement]
  Q --> S[Subscription: activate or extend]
  Q --> P[Physical: reserve, shipment, confirm]
  D --> F[Order finalizer]
  S --> F
  P --> F
  R[Recovery scans leases and due retries] --> O
  F --> H[Order and item history]
```

```mermaid
sequenceDiagram
  participant W as Worker
  participant D as PostgreSQL
  participant R as Recovery
  participant O as Outbox
  W->>D: Claim item; token + lease + attempt generation
  W--xD: Crash or lose ownership
  R->>D: Find expired lease or due retry
  R->>D: Lock parent, revalidate, schedule next attempt
  R->>O: Persist replacement event in same transaction
  O-->>W: At-least-once redelivery
  W->>D: Reclaim or observe completed effect
```

Order detail includes item, payment, shipment and event state. `GET /api/v1/orders` supports filtering and pagination. Successful effects are retained when another item fails; the final status exposes that partial outcome.

## SQL & Concurrency Engineering

The next four examples are **implementation-equivalent pseudocode/SQL**, not a claim that every displayed statement is sent verbatim. Source paths and existing test cases identify the executable implementation. All business transactions use PostgreSQL as the source of truth. The parent-first lock order is Order → Payment → Item → inventory/reservation/shipment where applicable; sorted item IDs are used for multi-item operations. Known-item claims use conditional updates, while independent recovery/outbox batches use `SKIP LOCKED`. The finalizer relies on `READ COMMITTED` plus a parent row lock. Transient deadlock/serialization conflicts are retried where implemented; stale ownership returns without committing an effect.

### 1. Idempotent order creation

**Problem:** concurrent requests with one key must produce one order and one payment, while a reused key with a different body must fail. Source: `OrdersService.createInner`, `createInTransaction`, `hashRequest` in [orders.service.ts](backend/src/modules/orders/orders.service.ts). Tests: [orders.e2e-spec.ts](backend/test/orders.e2e-spec.ts), including 20 concurrent duplicates, changed-product replay and conflicting body.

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

The unique constraint, not the precheck or Redis rate limit, resolves the insertion race. The transaction atomically retains or discards all five records; outbox recovery publishes after a crash or broker outage. No order is charged in the request path. A replay succeeds after catalog price or activation changes because existing-order lookup precedes product validation.

### 2. Concurrent physical inventory reservation

**Problem:** many workers can seek the last unit. Source: `InventoriesService.reserveAtomically`, `createReservation`, `confirmReservation`, `releaseReservation` in [inventories.service.ts](backend/src/modules/inventories/inventories.service.ts), coordinated by `PhysicalService` in [physical.service.ts](backend/src/modules/physical/physical.service.ts). Tests: [physical-postgres.e2e-spec.ts](backend/test/physical-postgres.e2e-spec.ts), including 100 buyers of one unit, restock races and duplicate delivery.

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

The worker claims its item first. Its effect transaction locks Order → Payment → Item, then inventory and any reservation/shipment. A zero-row update means insufficient stock and the item is failed according to the business path; it cannot oversell. The same transaction creates an item-unique `RESERVED` reservation and shipment. Confirmation and the authorized release path use these guarded updates in that transaction:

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

These updates are accompanied by conditional reservation-status updates; `CONFIRMED` is never released. Confirmation leaves available stock unchanged. A rollback removes the entire reservation/shipment effect. Non-negative CHECK constraints and unique product/item indexes backstop the state machine. A crash before commit rolls back; a crash after commit is recognized by persisted artifact and item status.

### 3. Safe item claim and completion

**Problem:** duplicate, delayed and out-of-order deliveries must not allow two workers to complete one item or let an expired worker overwrite a new owner. Source: `FulfillmentService.claimItem`, `completeOwnedItem`, `lockOrderPaymentAndItem` in [fulfillment.service.ts](backend/src/modules/fulfillment/fulfillment.service.ts). Tests: [fulfillment-postgres.e2e-spec.ts](backend/test/fulfillment-postgres.e2e-spec.ts) for concurrent claims, stale tokens and crash recovery; matching subscription/physical suites test effects.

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

The first commit establishes one claim generation. The completion transaction includes its entitlement/activation/reservation effect, event, finalization and `processed_messages` insertion. Zero updated rows means ownership was lost and the effect transaction rolls back. Unique per-item fulfillment records prevent duplicate business effects; `(consumer_name, message_id)` deduplicates deliveries. Expired leases and due retries are reconciled by recovery, which uses persisted attempts and new outbox identities. Redis lock expiry or loss cannot transfer SQL ownership.

### 4. Final order status update

**Problem:** two items may finish together; neither may publish a premature or duplicate terminal parent state. Source: `OrderFinalizationService.finalizeLockedOrderInner`, `derivePaidOrderStatus`, `countItemStatuses`, `terminalEventFor` in [order-finalization.service.ts](backend/src/modules/orders/order-finalization.service.ts). Tests: [order-finalization.service.spec.ts](backend/src/modules/orders/order-finalization.service.spec.ts), [fulfillment-postgres.e2e-spec.ts](backend/test/fulfillment-postgres.e2e-spec.ts) and [physical-postgres.e2e-spec.ts](backend/test/physical-postgres.e2e-spec.ts).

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
    if next in [COMPLETED, PARTIALLY_FAILED, FAILED]:
      INSERT INTO order_events(...terminal event, previous_status, new_status...);
COMMIT
```

The actual service uses Prisma `order.update` and `OrderEventsService.append` inside the caller's transaction; `new Date()` supplies `completedAt`. The pseudocode above shows the transaction shape. Parent locking serializes competing item completions; the second transaction aggregates the first committed item state. `(order_id, status)` supports aggregation. An item effect, status change and terminal event commit together or roll back together. Payment failure and unpaid cancellation follow separate guarded paths. An expired claim cannot reach this finalizer as a valid owner.

## Messaging & Reliability

`declareOrderflowTopology` in [rabbitmq.topology.ts](backend/src/infrastructure/rabbitmq/rabbitmq.topology.ts) declares durable exchanges: `orderflow.events` (topic), `orderflow.retry` and `orderflow.dlx` (direct). Payment routes `payment.requested` to `orderflow.payment`; fulfillment routes `fulfillment.digital.requested`, `fulfillment.subscription.requested` and `fulfillment.physical.requested` to their own work queues. Each has a retry queue and DLQ; all are durable quorum queues. Retry queues use TTL, dead-letter back to the work exchange with the original route, at-least-once dead-letter strategy and reject-publish overflow. Consumer prefetch is configurable (`PAYMENT_CONSUMER_PREFETCH=10`, `FULFILLMENT_CONSUMER_PREFETCH=20`). The vhost is `/`.

Outbox rows carry event type/version, stable event/message ID, aggregate and payload. RabbitMQ publication is persistent, mandatory and confirm-channel backed; unroutable or unconfirmed publishes are not treated as success. The envelope includes `messageId`, `correlationId`, `occurredAt`, version, type and payload, plus trace headers. Consumers validate it, use manual ACK and record terminal processing in PostgreSQL. A transient transport failure transfers to the retry exchange with an incremented retry header and ACKs the original only after confirmed transfer. Invalid or exhausted messages transfer to the DLX. A failed transfer leaves the original unacknowledged for delayed requeue. DLQ replay is manual.

RabbitMQ is at least once: messages may duplicate, arrive late or be out of order, and a worker can crash between SQL commit and ACK. Stable message IDs, processed-message uniqueness, item/payment state, generation counters, conditional claims, leases and unique fulfillment artifacts make database effects idempotent. Payment has a unique reference and one persisted row per order. Timeout is persisted, then queried through the simulator's status method; unresolved reconciliation exhaustion remains visible for operator investigation rather than being declared a failed charge. The simulator makes no real external charge, so exactly-once *external* payment is not established. Outbox relay claims in bounded batches with SQL ownership tokens and leases; a crash after broker confirm can republish, which consumers tolerate. No global FIFO or exactly-once delivery is claimed.

Recovery scans stale pending work, expired processing leases and due retries, rechecks eligibility under row locks and writes replacement outbox rows transactionally. Business attempts and transport retries have separate budgets. In split deployment `--worker-recovery` is required: a consumer ACKs a delivery whose item is already `PROCESSING` because durable recovery owns that state. On SIGTERM, workers stop new claims, wait for in-flight jobs within configured timeouts and leave unfinished leases/redeliveries recoverable. Manual retry locks Order → Payment → sorted Items, preserves successful effects and never recharges. Cancellation is restricted to an unpaid, unstarted order and races safely with the payment claim under the same parent-first lock order.

## Redis & Distributed Locking

`RedisService` uses one ioredis connection and `redlock-universal` to acquire short locks for payment and item work (default 15 seconds, validated 1–60 seconds). Lock release is handle/ownership based. A held or unavailable Redis lock falls back to PostgreSQL claiming; Redis never authorizes a charge, stock decrement or item completion. The dashboard overview is cached for a randomized 60–180 seconds. A 20-second generation lock, bounded wait and cache recheck reduce a stampede; timeout or Redis failure falls back to a PostgreSQL repeatable-read aggregation. Cached revenue can lag by its TTL.

The atomic Lua fixed-window limiter protects order creation by TCP peer address and authentication/seed endpoints. Order creation returns 429 on limit exhaustion but **fails open** when Redis is unavailable because SQL still guards correctness. Authentication rate limiting and JWT token-version checks **fail closed** with 503 on Redis outage. Password reset stores a hashed 120-second OTP and a token-version value in Redis. Redis AOF and `noeviction` are configured, but loss of Redis token-version data can invalidate revocation history. Redis is a performance/auth dependency, not the source of truth for orders, payments or inventory.

## API Reference & Postman

Import [orderflow.postman_collection.json](orderflow.postman_collection.json). The collection stores authentication tokens and resource IDs automatically. Swagger and Scalar expose the full endpoint contract.

| Endpoint (prefix `/api/v1`) | Purpose |
| --- | --- |
| `GET /health/live`, `GET /health/ready` | Liveness and dependency readiness |
| `POST /auth/signup`, `POST /auth/login` | JWT authentication |
| `POST /auth/forgot-password`, `POST /auth/reset-password` | Simulated OTP reset |
| `GET /auth/me` | Current identity |
| `POST/GET /customers`, `GET/PATCH /customers/:id` | Customers |
| `POST/GET /products`, `GET/PATCH /products/:id` | Product catalog |
| `POST/GET /orders`, `GET /orders/:id` | Create, filter, paginate and inspect orders |
| `POST /orders/:id/cancel` | Cancel an unpaid, unstarted order |
| `POST /orders/:id/retry` | Retry eligible paid failed items |
| `POST /orders/:id/items/:itemId/retry` | Retry one eligible item |
| `GET /payments`, `/digital-entitlements`, `/subscriptions`, `/inventories`, `/shipments` | Payment and fulfillment records |
| `POST /inventories/:id/restock` | Atomic restock |
| `GET /dashboard/overview` | Dashboard aggregates |
| `POST /seed-data`, `GET /seed-data/status` | Demo data generation and progress |

Order creation requires Bearer authentication, `Idempotency-Key`, customer ID and items. New requests return 201, identical replays 200, conflicting key reuse 409. Poll order detail for the asynchronous outcome and event history. Retry returns 202; cancellation returns 200 when eligible. Concurrent retry/cancellation and payment claims are guarded by parent-first SQL locks.

### Demo workflow

Sign up, select products, create a mixed order, inspect its initial status and poll until terminal. Review payment, entitlements, subscriptions, shipments and event history. To demonstrate manual retry, use a paid order with an insufficient-stock item, restock and retry that item. Successful effects are preserved.

Authentication uses Argon2id passwords and HS256 JWTs. Password reset uses a single-use simulated OTP printed in backend logs. Redis token versions invalidate older tokens after password reset. The dashboard stores tokens in localStorage. This is a shared evaluation dashboard, not a customer-isolated production system.

## Process Modes & Configuration

| Flag | Role |
| --- | --- |
| `--all` | HTTP API and every worker: payment, digital, subscription, physical, outbox and recovery. Physical consumption is included; physical recovery is still gated by `PHYSICAL_RECOVERY_ENABLED`. |
| `--worker` | Every worker in one process without the HTTP API: payment, digital, subscription, physical, outbox and recovery. Physical recovery is still gated by `PHYSICAL_RECOVERY_ENABLED`. |
| `--backend` | HTTP API only (also the default when no mode flag is passed) |
| `--worker-payment` | Payment worker |
| `--worker-digital` | Digital fulfillment worker |
| `--worker-subscription` | Subscription worker |
| `--worker-physical` | Physical fulfillment worker |
| `--worker-outbox` | Outbox relay worker |
| `--worker-recovery` | Recovery worker. Recovers digital and subscription work, plus physical work only when `PHYSICAL_RECOVERY_ENABLED=true`. |

Use `npm run dev:backend -- --worker` for all workers without HTTP, or pass individual flags after `--`. Individual worker flags may be combined; `--all`, `--worker` and `--backend` are mutually exclusive. For independent local processing, start the API, all required consumers, outbox and recovery. Physical recovery is enabled in `.env.example` via `PHYSICAL_RECOVERY_ENABLED=true`.

The default PostgreSQL pool limit is 10 per process: the unified Docker API/worker layout budgets up to 20 connections, compared with 70 for seven independent backend processes, excluding administrative connections. See `.env.example` for configuration, retry budgets and timeouts.

## Monitoring & Observability

The optional monitoring stack runs independently of business services. Prometheus scrapes application metrics and RabbitMQ per-queue metrics; Grafana provisions four dashboards and Prometheus/Jaeger datasources. Pino provides structured logs. OpenTelemetry propagates trace context through the outbox and RabbitMQ to the Collector and Jaeger.

- **Local:** `MONITORING_MODE=local` discovers host processes through dynamic file-SD targets in `deploy/monitoring/prometheus/targets/`. Unified and independent workers are discovered automatically.
- **Docker unified:** `MONITORING_MODE=docker` scrapes `backend:9100` and `worker:9100` through service DNS. Docker processes do not write host discovery files.
- **Docker independent:** use the independent configuration `deploy/monitoring/prometheus/prometheus.docker-independent.yml` and the service selection supported by the current monitoring Compose file. Enable only the desired worker services; align monitoring with that selection and recreate the monitoring service when switching modes. Confirm the exact environment variable names against the current Compose configuration.

Check [Prometheus targets](http://localhost:9090/targets) and [Grafana](http://localhost:3002). The four dashboards cover API, RabbitMQ/workers, business operations and system resources. The same dashboards support both deployment methods. Jaeger traces can be searched by service, operation or `order.id`.

Metrics and traces are best-effort, not a financial ledger. Monitoring outages do not block business transactions. Jaeger stores traces in memory; Prometheus and Grafana use persistent volumes. Application metrics use a dedicated listener rather than the business API port. RabbitMQ uses vhost `/`.

## Testing & Benchmark Results

Final regression verification reported 311/311 unit tests and 182/182 E2E tests passed, both application builds, lint and type checking passed, and all three Compose files validated. Both dependency audits subsequently returned zero vulnerabilities. These are npm dependency checks, not a full security audit. Local and Docker deployments with unified and independent workers were exercised on disposable infrastructure; smoke checks passed 9/9 in the reported smoke runs.

```bash
npm run test
npm run test:e2e
npm run build
npm run lint
```

Run E2E against disposable infrastructure, not valuable development data. For load testing, install the standalone k6 binary and start the full processing workflow:

```bash
npm run test:load -- smoke
npm run test:load -- normal
```

Other scenarios: `stress`, `spike`, `idempotency`, `inventory`, `e2e`. See [load-tests/README.md](load-tests/README.md) for setup, thresholds and invariant queries. High-concurrency runs require temporarily raised order creation rate limits. Run scenarios sequentially.

### Local benchmark

Apple M4 (10 logical CPUs, 24 GB RAM), Node 22.22.3, k6 2.4.0, Docker Desktop, one `--all` backend with a 10-connection pool. Expected business failures are not unexpected HTTP errors.

| Latest scenario | Requests | RPS | HTTP p50 / p95 / p99 (ms) | Outcome |
| --- | ---: | ---: | ---: | --- |
| Smoke | 12 | 10.11 | 4.22 / 22.28 / 29.12 | 9/9 checks |
| Normal, stable run | 16,900 | 70.25 | 14.30 / 112.18 / 233.46 | 0% unexpected errors |
| Stress, up to 200 VUs | 64,853 | 179.87 | 64.81 / 294.49 / 503.59 | 0% unexpected errors; 169.15 s outbox drain |
| Spike | 11,562 | 95.93 | 21.23 / 98.53 / 130.28 | 0% unexpected errors |
| Idempotency, 100-way burst | 108 | 20.88 | 118.88 / 165.91 / 168.20 | 1 create, 99 replays, 1 expected conflict |
| Inventory, 100-way burst | 206 | 12.36 | 15.85 / 219.94 / 226.97 | 15 confirmed units from stock 15; no negative stock |
| End-to-end, four order types | 19 | 8.95 | 13.46 / 25.84 / 40.25 | 3 completed, 1 expected payment failure |

Two earlier normal runs exceeded their unexpected-error thresholds during simultaneous infrastructure restarts (1.15% and 2.14%; initiator unknown). The stable stress run accumulated roughly 9,300 pending outbox events and drained in 169.15 seconds. Split-worker capacity was not benchmarked. These are single-machine observations, not production capacity or SLA claims.

Controlled failure checks covered Redis, RabbitMQ and PostgreSQL outages, payment/outbox worker termination, duplicate deliveries, graceful shutdown and expired-lease recovery. PostgreSQL outage returned HTTP 500 for `/auth/me`; this remains a limitation.

## Design Decisions & Trade-offs

| Decision | Rationale and benefit | Cost or alternative |
| --- | --- | --- |
| Modular monolith, independently executable roles | Shared model and transactions keep the MVP coherent while processes scale by role. | More shared-code coupling than separate services; splitting later needs explicit contracts. |
| PostgreSQL + Prisma with targeted SQL | Prisma handles model access; SQL row locks/conditional updates protect concurrent state. | DB contention/pool size constrain throughput; optimistic in-memory locks would not be durable. |
| RabbitMQ and transactional outbox | API returns quickly; business row and publication intent commit atomically. | At-least-once publication and relay backlog; direct API-to-broker dual write could lose work. |
| Redis as supplementary coordinator | Short locks reduce duplicate contention; cache and limits protect read/edge traffic. | Redis may be unavailable; correctness therefore stays in SQL. |
| Leases, tokens and bounded retries | A crashed worker can be reclaimed and stale owners are rejected. | Timeout tuning and reconciliation are operational obligations; infinite requeue would hide failures. |
| Separate fulfillment processors | Each item type owns its side effect and uniqueness rule. | More queues/workers; one generic processor would blur invariants. |
| Retain successful effects on partial failure | Makes local simulation and audit history explicit without unsafe rollback of delivered effects. | Production needs refund/compensation policy; no automatic refund here. |
| Integer Toman amounts | Exact price and total arithmetic with PostgreSQL BIGINT. | Currency/unit conversion must be explicit at real provider boundaries. |
| Shared local infrastructure | Easier demonstration and end-to-end observation. | Test isolation is weaker and local resource contention affects benchmarks. |

The simulator derives outcomes deterministically from a payment reference. It does not prove external exactly-once charging; a real provider needs an idempotency key and authoritative status inquiry. `PaymentProviderService` states this boundary.

## Assumptions & Known Limitations

- Payment, shipping and SMS are simulated; no external exactly-once charging guarantee or automatic refunds. Paid successful effects are retained on partial failure.
- Authentication is shared-demo only: no customer-level authorization or full RBAC. OTP logging, public seed endpoints and development credentials are not production-safe. Destructive seed reset requires loopback and explicit confirmation.
- DLQ replay and exhausted payment/outbox reconciliation require operator intervention. Per-order event history is available; no global events API is provided.
- Redis token-version loss can restore version-zero JWT validity; dashboard caching can lag and localStorage tokens are exposed to XSS.
- Recovery can emit redundant requests under backlog; database effects remain idempotent. Pool and outbox throughput were observed bottlenecks under stress.
- Existing databases with old migration history need explicit reconciliation. Fresh installation is the supported evaluation path.

Production use requires resource authorization, secrets management, provider-backed payment idempotency/refunds, durable telemetry, DLQ operations and capacity tuning.

## Project Structure & References

```text
.
├── frontend-app/      # Next.js demonstration dashboard
├── backend/
│   ├── src/
│   │   ├── main.ts            # Single entry point
│   │   ├── app.module.ts      # Root module
│   │   ├── common/            # Process mode, env validation, HTTP setup
│   │   ├── database/          # Prisma schema and service
│   │   ├── infrastructure/    # RabbitMQ, Redis, observability
│   │   └── modules/           # Feature modules
│   ├── test/                  # End-to-end tests
│   └── Dockerfile
├── deploy/
│   ├── apps/docker-compose.yml        # API, workers and frontend
│   ├── infra/docker-compose.yml       # PostgreSQL, Redis, RabbitMQ
│   └── monitoring/                    # Optional Prometheus, Grafana dashboards, Collector, Jaeger
├── docs/                      # Architecture and design notes
├── load-tests/                # Native k6 scenarios, helpers and documentation
└── scripts/init-infra.sh
```

Read the [architecture notes](docs/architecture.md) for details on process roles, payment processing, the transactional outbox, messaging, locking and graceful shutdown.
