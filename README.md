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

[Quick Start](#quick-start--installation) · [Process Modes](#process-modes--configuration) · [Commands](#commands) · [Architecture](#system-architecture)

</div>

## Table of Contents

1. [Project Overview](#project-overview)
2. [Assignment Requirements & Compliance](#assignment-requirements--compliance)
3. [Technology Stack](#technology-stack)
4. [Quick Start & Installation](#quick-start--installation)
5. [System Architecture](#system-architecture)
6. [Database Design & ERD](#database-design--erd)
7. [Order Lifecycle & Sequence Diagrams](#order-lifecycle--sequence-diagrams)
8. [SQL & Concurrency Engineering](#sql--concurrency-engineering)
9. [Messaging & Reliability](#messaging--reliability)
10. [Redis & Distributed Locking](#redis--distributed-locking)
11. [API Reference & Postman](#api-reference--postman)
12. [Authentication & Demo Access](#authentication--demo-access)
13. [Process Modes & Configuration](#process-modes--configuration)
14. [Monitoring & Observability](#monitoring--observability)
15. [Testing & Benchmark Results](#testing--benchmark-results)
16. [Design Decisions & Trade-offs](#design-decisions--trade-offs)
17. [Assumptions & Known Limitations](#assumptions--known-limitations)
18. [Project Structure & References](#project-structure--references)

## Project Overview

OrderFlow is a NestJS modular monolith. One codebase, one entry point and one Docker image run as an HTTP API, as individual workers, as all workers in a single process without the HTTP API, or as both. CLI flags choose the role of each process.

The project currently provides process modes, validated configuration, database and messaging infrastructure, a transactional outbox publisher, an asynchronous payment worker with recovery and reconciliation, a shared fulfillment module, digital, subscription and physical fulfillment workers, health checks, structured logging, Docker setup, and REST APIs for customers, products, orders, payments, digital entitlements, subscriptions, inventories and shipments. Successful payments create durable fulfillment outbox events. Digital, subscription and physical items are fulfilled asynchronously. Payment happens before fulfillment, so an insufficient-stock failure can occur after a successful payment. The MVP keeps successful item effects and records failed items without automatically refunding the order. Paid failed items can be scheduled for manual fulfillment retry without charging the customer again.

Monetary values are stored as PostgreSQL `BIGINT` amounts in whole Iranian Toman (تومان). API requests send prices as non-negative integer strings, and responses return the same integer strings. Floating-point arithmetic is not used.

## Assignment Requirements & Compliance

The [original assignment](Backend%20System%20Design%20Hiring%20Task%20-%20Order%20Processing%20%281%29%20%281%29%281%29.md) is the scope. “Verified” below refers to existing tests or dated reports; no tests were rerun for this README. The detailed test evidence and verification limits appear in [Testing and Benchmark Results](#testing--benchmark-results).

| Assignment requirement | Implementation and evidence | Status |
| --- | --- | --- |
| Node.js/TypeScript, NestJS, PostgreSQL, Redis, RabbitMQ, Prisma | Backend package, Prisma schema, Redis and RabbitMQ modules; clean source installation reported | Implemented; install verified |
| Product catalog, physical stock and optional metadata | Product APIs and seed, `products`, `inventories`; product and seed E2E tests | Verified by existing tests |
| Idempotent asynchronous order API, server prices and persisted items | `OrdersService.createInner`/`createInTransaction`, unique key, transactional outbox; order E2E duplicate race | Verified by existing tests |
| Simulated success, failure and timeout; one durable payment result | Payment worker/provider, unique payment reference, recovery and reconciliation; payment PostgreSQL/RabbitMQ E2E | Verified for simulator; external charges out of scope |
| Separate digital, subscription and physical processors | Entitlement, activation, stock reservation and shipment modules; processor E2E tests | Verified by existing tests |
| Item/order statuses, detail/list/filter/pagination, eligible retry | Orders API, finalizer, manual retry and E2E tests | Verified by existing tests |
| Event history | `order_events` and order-detail timeline; order/payment/fulfillment E2E | Verified per order; global events list is optional and absent |
| SQL transactions, locks, idempotent consumers, inventory safety | Four concrete examples below; 100-way inventory and duplicate-delivery tests | Verified by existing tests and local load run |
| Short Redis lock, caching, rate limiting | Redis service, dashboard cache, order/auth limits; unit and E2E tests | Implemented; Redis outage behavior verified |
| At-least-once RabbitMQ, crash recovery, delayed/duplicate messages | Outbox, publisher confirms, leases, recovery, retry/DLQ; E2E and live failure tests | Verified for tested scenarios; no exactly-once delivery claim |
| Data model, migrations, safe money, constraints and indexes | Prisma schema and consolidated initial migration; `BIGINT` Toman snapshots and SQL checks | Implemented; isolated initial-migration schema equivalence verified |
| Load/failure scenarios, partial-effect policy | k6 seven-scenario run and live outage/worker-crash run; retained successful effects | Verified in local setup; backlog amplification remains |
| README/local setup, API docs or collection, architecture/sequence diagrams | This README, Swagger/Scalar, Postman collection, Mermaid diagrams | Implemented; both deployment modes verified in the later isolated run |
| Logs, metrics, tracing and health | Pino, Prometheus, OTLP/Jaeger, liveness/readiness | Implemented and covered by dated reports |
| UI, real payment/shipping/SMS integrations | UI is optional and supplied; integrations are explicitly simulated | Optional / accepted MVP scope |

## Technology Stack

| Area | Technology |
| --- | --- |
| Runtime and framework | Node.js 22, NestJS 12 with Express, TypeScript (strict, ESM) |
| Database | PostgreSQL, Prisma ORM |
| Cache and locking | Redis, ioredis, redlock-universal |
| Messaging | RabbitMQ, amqplib |
| API | class-validator, class-transformer, Swagger, Helmet |
| Scheduling | @nestjs/schedule |
| Observability | Pino, NestJS Observe (optional), `prom-client` application metrics, OpenTelemetry traces. Optional Prometheus, Grafana, OpenTelemetry Collector and Jaeger stack |
| Tooling | Vitest, Oxlint, Docker Compose |

## Quick Start & Installation

Use Node.js 22.22.3 and Docker Compose v2. Run commands from the repository root. The two methods are independent. The commands below use the default ports and named Docker resources; inspect existing `orderflow-*` volumes, containers, and network before starting a new installation. Use isolated names and ports if they belong to another installation.

### Method 1: Local Development

The applications run on the host. PostgreSQL, Redis, RabbitMQ, and monitoring run in Docker.

```bash
npm run infra:init          # mandatory: create .env, network, and volumes
npm run install:all         # mandatory: install both apps and generate Prisma client
npm run infra:up            # mandatory: wait for healthy infrastructure
npm run monitoring:up       # optional: Prometheus, Grafana, collector, Jaeger
npm run seed                # mandatory: development migration preflight/deploy and idempotent demo seed
npm run dev:backend -- --all # terminal 1: API plus all six worker roles
npm run dev:frontend-app    # terminal 2: dashboard
```

The `.env` created by `infra:init` controls credentials and host ports. `npm run seed` and `npm run dev:backend` automatically run the development migration preflight and `prisma migrate deploy`; applied migrations are skipped. `npm run prisma:generate --prefix backend` regenerates the Prisma client if necessary. `npm run dev:all` is an alternative combined command for the API and frontend, but starts the backend without `--all`; start workers separately for processing. Stop the foreground applications with Ctrl+C, then run `npm run monitoring:down` and `npm run infra:down` if this installation owns those resources. These down commands leave named volumes intact.

### Method 2: Fully Dockerized Deployment

Docker Compose v2 and npm for invoking root scripts are the only host prerequisites. Backend and frontend dependencies are installed inside multi-stage image builds; no host `node_modules` is needed. Before startup, set `MONITORING_MODE=docker` and leave `MONITORING_WORKER_MODE=unified` in the `.env` created by `infra:init`.

```bash
npm run infra:init
# Edit .env: set MONITORING_MODE=docker and MONITORING_WORKER_MODE=unified.
npm run infra:up
npm run monitoring:up  # optional; start before applications to capture startup traces
docker compose --env-file .env -f deploy/apps/docker-compose.yml --profile setup build --pull=false migrate
docker compose --env-file .env -f deploy/apps/docker-compose.yml --profile setup run --rm migrate
docker compose --env-file .env -f deploy/apps/docker-compose.yml --profile setup run --rm migrate npx prisma db seed
npm run app:up
```

The `migrate` profile uses the backend build stage with Prisma CLI and `tsx`. It does not start with `app:up`; the API and default unified worker use the pruned production image. The migration and seed commands were verified against a fresh isolated database. For a populated database with the former 14-migration history, follow the baseline procedure in [Database Design & ERD](#database-design--erd) before applying the consolidated migration. Stop with `npm run app:down`, `npm run monitoring:down`, and `npm run infra:down`; these commands leave named volumes intact.

The default [`deploy/apps/docker-compose.yml`](deploy/apps/docker-compose.yml) runs one `--worker` container for all six roles. The complete individual worker definitions remain commented in that file. To switch, run `npm run app:down`, comment out the unified `worker` service, uncomment the required individual services, set `MONITORING_WORKER_MODE=independent` and list exactly the enabled service names in `MONITORING_WORKER_SERVICES` in `.env`, run `npm run monitoring:up` to recreate Prometheus with matching targets, then run `npm run app:up`. Reverse these steps to restore unified mode. Do not run both worker configurations together. A disabled individual service must not remain in the active Prometheus target configuration.

### URLs, verification, and troubleshooting

| Service | Default URL |
| --- | --- |
| Frontend login | <http://localhost:3001/login> |
| API health, liveness, readiness | <http://localhost:3000/api/v1/health>, `/live`, `/ready` |
| Swagger / Scalar | <http://localhost:3000/api/v1/docs-swagger>, <http://localhost:3000/api/v1/docs-scalar> |
| RabbitMQ management | <http://localhost:15672> |
| Prometheus / Grafana / Jaeger | <http://localhost:9090>, <http://localhost:3002>, <http://localhost:16686> |

The default seeded demo customer is `09128880001` / `orderflow`; override `DEMO_CUSTOMER_PHONE` and `DEMO_CUSTOMER_PASSWORD` before seeding. Infrastructure and Grafana credentials are in `.env`. For a smoke check, run `BASE_URL=http://localhost:3000/api/v1 npm run test:load -- smoke` if k6 is installed. Check `npm run infra:status`, `npm run monitoring:status`, and `docker compose --env-file .env -f deploy/apps/docker-compose.yml ps` for container health. If Docker `npm ci` reports a lockfile mismatch, regenerate and commit the matching lockfile with the image's npm version. If registry access times out, retry the build with local base images and inspect the exact failing stage before changing network configuration.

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

The Prisma model is [backend/src/database/schema.prisma](backend/src/database/schema.prisma); the single committed [initial SQL migration](backend/src/database/migrations/20270101000000_init/migration.sql) includes custom CHECK constraints, the outbox claim index, and the payment-reference trigger. UUID primary keys identify business rows. Foreign keys use `RESTRICT` or `NO ACTION` so history is not silently deleted. Apply the initial migration with `prisma migrate deploy` **only to a fresh database**; seed operations are idempotent and do not reset stock. In isolated temporary databases, applying the former 14 migrations and applying the initial migration produced equivalent PostgreSQL catalogs: 14 tables, 135 columns by name and definition, 59 enum values, 65 constraints, 64 indexes, one function, and one trigger. Historical ALTER/DROP operations leave different physical column positions, which are not part of the functional schema.

**Existing databases:** Consolidating the repository files does not rewrite an existing database's `_prisma_migrations` history. Do not run the new initial migration on a database that already has the schema, and do not use `migrate reset` or a data-loss push. First verify the target host, port, database, schema, catalog, and all 14 successful historical migration records. Reconciling that history to the single initial migration requires a reviewed, backed-up baseline procedure; it was not performed on any existing OrderFlow database. Do not run migration commands against a database with the old history until that reconciliation is approved and completed.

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

### Payment and fulfillment configuration

The consumer acknowledges a RabbitMQ delivery only after a durable payment outcome, a confirmed retry or dead-letter transfer, or a PostgreSQL recovery state that owns the remaining work. Defaults:

| Variable | Default |
| --- | --- |
| `PAYMENT_CONSUMER_PREFETCH` | `10` |
| `PAYMENT_PROVIDER_TIMEOUT_MS` | `5000` |
| `PAYMENT_PROCESSING_LEASE_MS` | `60000` |
| `PAYMENT_MAX_ATTEMPTS` | `5` |
| `PAYMENT_RETRY_DELAY_MS` | `10000` |
| `PAYMENT_RETRY_MAX_ATTEMPTS` | `5` |
| `PAYMENT_RECOVERY_CRON_EXPRESSION` | `*/10 * * * * *` |
| `PAYMENT_RECOVERY_BATCH_SIZE` | `100` |
| `PAYMENT_RECOVERY_CONCURRENCY` | `10` |
| `PAYMENT_RECONCILIATION_MAX_ATTEMPTS` | `5` |
| `PAYMENT_RECONCILIATION_BASE_DELAY_MS` | `10000` |
| `PAYMENT_RECONCILIATION_MAX_DELAY_MS` | `60000` |
| `PAYMENT_LOCK_TTL_MS` | `15000` |
| `PAYMENT_SHUTDOWN_TIMEOUT_MS` | `30000` |
| `PAYMENT_SIMULATION_SUCCESS_RATE` | `80` |
| `PAYMENT_SIMULATION_FAILURE_RATE` | `15` |
| `PAYMENT_SIMULATION_TIMEOUT_RATE` | `5` |

Digital and subscription fulfillment share these defaults:

| Variable | Default |
| --- | --- |
| `FULFILLMENT_CONSUMER_PREFETCH` | `20` |
| `FULFILLMENT_PROCESSING_LEASE_MS` | `30000` |
| `FULFILLMENT_MAX_ATTEMPTS` | `3` |
| `FULFILLMENT_RETRY_BASE_DELAY_MS` | `5000` |
| `FULFILLMENT_RETRY_MAX_DELAY_MS` | `60000` |
| `FULFILLMENT_TRANSPORT_RETRY_DELAY_MS` | `10000` |
| `FULFILLMENT_TRANSPORT_MAX_RETRIES` | `5` |
| `FULFILLMENT_RECOVERY_CRON_EXPRESSION` | `*/10 * * * * *` |
| `FULFILLMENT_RECOVERY_BATCH_SIZE` | `100` |
| `FULFILLMENT_RECOVERY_CONCURRENCY` | `10` |
| `FULFILLMENT_LOCK_TTL_MS` | `15000` |
| `FULFILLMENT_SHUTDOWN_TIMEOUT_MS` | `30000` |
| `PHYSICAL_RECOVERY_ENABLED` | `false` |
| `FULFILLMENT_PENDING_RECOVERY_GRACE_MS` | `60000` |
| `FULFILLMENT_PENDING_RECOVERY_MAX_OUTBOX_EVENTS` | `4` |
| `MANUAL_RETRY_ADDITIONAL_ATTEMPTS` | `3` |
| `MANUAL_RETRY_MAX_TOTAL_ATTEMPTS` | `12` |
| `POSTGRES_POOL_MAX` | `10` |
| `REDIS_DB` | `0` |

Each process opens at most `POSTGRES_POOL_MAX` connections. The default Compose deployment runs one API process and six always-on workers (`payment`, `digital`, `subscription`, `physical`, `outbox`, `recovery`), so the default budget is about 70 connections plus administration. Each worker remains independently scalable. PostgreSQL 16 defaults to `max_connections=100`. Prefetch and recovery concurrency wait on those pooled connections; they do not each need a dedicated connection. Transaction timeout for dashboard aggregation is 15 seconds. Pool acquisition timeout defaults to 5 seconds.

The persisted order item `maxAttempts` is the business retry limit. `FULFILLMENT_MAX_ATTEMPTS` is applied only when new items are created. Transport retries use RabbitMQ and do not increment business attempts.

### Transactional outbox configuration

The outbox publisher runs only in `--worker-outbox`, `--worker` and `--all`. It claims pending rows in PostgreSQL, publishes payment and fulfillment events to RabbitMQ with publisher confirms, and marks the row `PUBLISHED` only after a positive confirm. Defaults:

| Variable | Default |
| --- | --- |
| `OUTBOX_CRON_EXPRESSION` | `*/1 * * * * *` |
| `OUTBOX_BATCH_SIZE` | `100` |
| `OUTBOX_PUBLISH_CONCURRENCY` | `10` |
| `OUTBOX_LEASE_DURATION_MS` | `60000` |
| `OUTBOX_MAX_ATTEMPTS` | `10` |
| `OUTBOX_RETRY_BASE_DELAY_MS` | `1000` |
| `OUTBOX_RETRY_MAX_DELAY_MS` | `60000` |
| `OUTBOX_PUBLISH_CONFIRM_TIMEOUT_MS` | `5000` |
| `OUTBOX_SHUTDOWN_TIMEOUT_MS` | `30000` |

Startup rejects incompatible combinations, for example a publish concurrency larger than the batch size or a lease that is not longer than the confirm timeout.

## Redis & Distributed Locking

`RedisService` uses one ioredis connection and `redlock-universal` to acquire short locks for payment and item work (default 15 seconds, validated 1–60 seconds). Lock release is handle/ownership based. A held or unavailable Redis lock falls back to PostgreSQL claiming; Redis never authorizes a charge, stock decrement or item completion. The dashboard overview is cached for a randomized 60–180 seconds. A 20-second generation lock, bounded wait and cache recheck reduce a stampede; timeout or Redis failure falls back to a PostgreSQL repeatable-read aggregation. Cached revenue can lag by its TTL.

The atomic Lua fixed-window limiter protects order creation by TCP peer address and authentication/seed endpoints. Order creation returns 429 on limit exhaustion but **fails open** when Redis is unavailable because SQL still guards correctness. Authentication rate limiting and JWT token-version checks **fail closed** with 503 on Redis outage. Password reset stores a hashed 120-second OTP and a token-version value in Redis. Redis AOF and `noeviction` are configured, but loss of Redis token-version data can invalidate revocation history. Redis is a performance/auth dependency, not the source of truth for orders, payments or inventory.

`POST /api/v1/orders` uses a Redis fixed-window limit (`ORDER_CREATE_RATE_LIMIT` requests per `ORDER_CREATE_RATE_LIMIT_WINDOW_MS`, default 30 per 60 seconds) keyed by the TCP client address. Unverified proxy headers such as `X-Forwarded-For` are ignored. The API returns HTTP 429 when the limit is exceeded. Rate limiting is not used for idempotency. If Redis is unavailable, the limiter fails open: order creation continues and PostgreSQL remains the source of idempotency.

## API Reference & Postman

| Endpoint | Purpose |
| --- | --- |
| `GET /api/v1` | Service name, version and current process mode |
| `GET /api/v1/health` | Overall health with uptime |
| `GET /api/v1/health/live` | Liveness, independent of external services |
| `GET /api/v1/health/ready` | Readiness of PostgreSQL, Redis and RabbitMQ |
| `POST /api/v1/seed-data` | Public asynchronous generator for additional Persian automotive demo data. Returns HTTP 202; existing records are kept. |
| `GET /api/v1/seed-data/status` | Progress and last result of the public seed generator |
| `POST /api/v1/auth/signup` | Create a customer account and return a JWT access token |
| `POST /api/v1/auth/login` | Log in and return a JWT access token |
| `POST /api/v1/auth/forgot-password` | Start simulated password reset. Always returns the same accepted message. |
| `POST /api/v1/auth/reset-password` | Consume a simulated OTP and set a new password. |
| `GET /api/v1/auth/me` | Current authenticated customer. Requires `Authorization: Bearer <accessToken>`. |
| `POST/GET /api/v1/customers`, `GET/PATCH /api/v1/customers/:id` | Create, list, read and update customers. Requires a Bearer token. |
| `POST/GET /api/v1/products`, `GET/PATCH /api/v1/products/:id` | Create, list, read and update products. Requires a Bearer token. |
| `POST/GET /api/v1/orders` | Create and list orders. Create requires `Idempotency-Key` and is rate limited per client address. |
| `GET /api/v1/orders/:id` | Order details, payment, items, fulfillment and events |
| `POST /api/v1/orders/:id/cancel` | Cancel an unpaid pending order. Returns HTTP 200. |
| `POST /api/v1/orders/:id/retry` | Schedule manual retry for eligible failed items. Returns HTTP 202. |
| `POST /api/v1/orders/:id/items/:itemId/retry` | Schedule manual retry for one eligible failed item. Returns HTTP 202. |
| `GET /api/v1/payments` | Paginated persisted payment results |
| `GET /api/v1/digital-entitlements` | Paginated digital entitlements created by fulfillment |
| `GET /api/v1/digital-entitlements/:id` | Digital entitlement details |
| `GET /api/v1/subscriptions` | Paginated subscriptions created by fulfillment |
| `GET /api/v1/subscriptions/:id` | Subscription details with effective status and remaining validity |
| `GET /api/v1/subscriptions/:id/activations` | Immutable subscription activation history |
| `GET /api/v1/inventories` | Paginated physical inventory |
| `GET /api/v1/inventories/:id` | Inventory details and recent reservations |
| `POST /api/v1/inventories/:id/restock` | Atomically increase available quantity |
| `GET /api/v1/shipments` | Paginated shipments created by physical fulfillment |
| `GET /api/v1/shipments/:id` | Shipment details |
| `GET /api/v1/dashboard/overview` | Aggregated dashboard overview. Accepts `period=7d\|30d\|90d` or a custom `from`/`to` range. Requires a Bearer token. |
| [`http://localhost:3001/login`](http://localhost:3001/login) | Customer login |
| [`http://localhost:3001/signup`](http://localhost:3001/signup) | Customer signup |
| [`http://localhost:3001`](http://localhost:3001) | Persian RTL demonstration dashboard. Requires login. |
| [`/api/v1/docs-swagger`](http://localhost:3000/api/v1/docs-swagger) | Swagger UI |
| [`/api/v1/docs-scalar`](http://localhost:3000/api/v1/docs-scalar) | Scalar API reference |
| `GET /metrics` on the dedicated metrics listener | Prometheus application metrics. Not served by the business API port. |

A healthy `/health/ready` response looks like this. `/health` and `/health/ready` return `503` when a dependency is unavailable.

```json
{
  "status": "ok",
  "checks": { "postgres": "up", "redis": "up", "rabbitmq": "up" }
}
```

### Postman collection

Import [`orderflow.postman_collection.json`](orderflow.postman_collection.json) directly into Postman. It is self-contained and uses collection variables, so no separate environment file is required. Start the backend and infrastructure first, then run `Application & Health`, `Authentication > Signup` (or `Login`), and the seed/product requests in order. Successful authentication and resource requests automatically store IDs such as `accessToken`, `customerId`, `productId`, `inventoryId`, and `orderId` in the collection.

The password-reset flow uses a simulated OTP: run `Authentication > Forgot password (request simulated OTP)`, read the OTP printed by the backend in its logs, set the collection variable `otp`, and run `Reset password with OTP`. Order processing is asynchronous; use the bounded polling request in `Business Scenarios` and then inspect payments, entitlements, subscriptions, or shipments.

The destructive seed reset is disabled by default. To use it against a local backend only, set `allowDestructiveReset` to `true`, run that single request, and restore the variable to an empty value. The request sends `clearExistingData: true` and `X-Confirm-Reset: true`; the backend additionally requires a loopback connection.

### Common order responses

`POST /api/v1/orders` requires Bearer auth, customer ID, one or more items and `Idempotency-Key`. A new order returns HTTP 201 and its current status; a same-body replay returns 200 and the same order ID; a changed body with the same key returns 409. The work proceeds asynchronously. A rejected validation request returns 400; unavailable products or customers follow controller/service 404 or 409 behavior. `GET /api/v1/orders/:id` includes payment, item states, shipment/fulfillment records and event history. List endpoints use filtering and pagination. Retry accepts eligible paid failed items with 202; cancellation returns 200 only for eligible unpaid pending orders. The authoritative endpoint contract is the generated Swagger/Scalar reference and the importable Postman collection.

### Manual fulfillment retry

Paid orders with eligible `FAILED` items can be retried without charging the customer again:

```http
POST /api/v1/orders/:id/retry
POST /api/v1/orders/:id/items/:itemId/retry
```

Both endpoints require a Bearer token and return HTTP 202 when retry work is scheduled. HTTP 202 means the retry was accepted, not that fulfillment has completed. HTTP 404 is returned for a missing order or an item that does not belong to the order. HTTP 409 is returned when retry is not allowed or no eligible failed items exist.

An item is eligible only when the order is not `CANCELLED` or `COMPLETED`, payment is `SUCCEEDED`, the item is `FAILED`, the failure reason is not an integrity error, persisted fulfillment effects are consistent, and the lifetime attempt limit has not been reached. `INSUFFICIENT_INVENTORY` is eligible. `RETRY_PENDING` items stay with automatic recovery. Completed, cancelled, pending and processing items are not retried.

Retry scheduling runs in one PostgreSQL transaction and locks `Order → Payment → Order Items`. Eligible items move from `FAILED` to `PENDING`. Attempts are never reset. `maxAttempts` becomes `min(max(currentMaxAttempts, currentAttempts + MANUAL_RETRY_ADDITIONAL_ATTEMPTS), MANUAL_RETRY_MAX_TOTAL_ATTEMPTS)` and is never lowered. The worker increments attempts only after it claims the item. Each scheduled item writes a `RETRY_SCHEDULED` event with `trigger: MANUAL` and a new fulfillment outbox event whose `expectedAttempts` equals the current attempts value.

Concurrent duplicate requests are rejected with HTTP 409 rather than replaying the original response. The first successful request moves the item to `PENDING`; later requests observe that status and stop. Successful digital entitlements, subscription activations, reservations and shipments are left unchanged. Payment retry and refunds are outside this phase.

### Order cancellation

Unpaid orders can be cancelled before payment processing starts:

```http
POST /api/v1/orders/:id/cancel
```

The endpoint requires a Bearer token and returns HTTP 200 with the current order details. HTTP 200 is also returned when the order is already cancelled. HTTP 404 is returned for a missing order. HTTP 409 is returned when cancellation is no longer allowed.

Cancellation is allowed only when the order is `PENDING`, the payment is `PENDING` with zero attempts, payment processing has never started, every item is still `PENDING`, and no fulfillment effects exist. Processing, successful, failed, timed-out, paid, completed and partially failed orders are rejected. Paid orders cannot be cancelled because refunds are outside this MVP.

Cancellation runs in one PostgreSQL transaction and locks `Order → Payment → Order Items`. Items are locked in ascending id order. The payment is marked `CANCELLED` rather than `FAILED`. Amount, reference, attempts and audit history are preserved. One `ORDER_CANCELLED` event is recorded. Duplicate and concurrent requests return the existing cancelled state and do not create a second event.

The payment worker and payment recovery use the same parent-order-first lock order. If cancellation commits first, payment never starts. If the payment claim commits first, cancellation returns HTTP 409. Historical `PAYMENT_REQUESTED` outbox events are not deleted. Delayed or duplicate payment messages for a cancelled order are acknowledged as no-ops and are not sent to the DLQ. Cancelled payments are not recovered, reconciled or charged later.

Automatic recovery still owns `RETRY_PENDING` items and expired processing leases. Manual retry is the controlled exception that can reopen a paid `FAILED` or `PARTIALLY_FAILED` order to `PROCESSING`. `OrderFinalizationService` then finalizes the order after workers finish.

## Authentication & Demo Access

Authentication verifies identity. It does **not** implement customer-level authorization or tenant isolation: this is a shared technical-evaluation dashboard. Authenticated demo users can inspect shared customer/order resources and, where an endpoint permits, perform shared operational actions. This was accepted for evaluator convenience in a controlled local environment; it must not be deployed unchanged for real customer data. There is no complete RBAC implementation. Public seed-generation endpoints are similarly deliberate demo conveniences, with rate limiting, one active generation at a time and loopback-plus-confirmation safeguards for destructive reset.

This MVP adds customer authentication only. Signup and login issue a JWT access token. Send it as `Authorization: Bearer <accessToken>`. Health endpoints, signup, login, forgot-password, reset-password, service metadata, `POST /api/v1/seed-data`, `GET /api/v1/seed-data/status` and local API docs stay public. Other HTTP APIs require a valid token.

`JWT_SECRET` must be at least 32 characters. `JWT_EXPIRES_IN` defaults to `24h` and cannot exceed `7d`. Tokens use HS256. The payload contains `sub` with the customer ID and `tv` with the Redis token version. Passwords are stored as Argon2id hashes on the existing `customers` table. Customers created by the original seed or customer APIs keep a null hash and cannot log in until a password is set by signup of a new account. Signup requires first name, last name, phone and password. Signup never attaches a password to an existing phone.

Login uses phone and password. Login, signup, forgot-password and reset-password reuse the Redis fixed-window limiter (`AUTH_LOGIN_RATE_LIMIT`, `AUTH_SIGNUP_RATE_LIMIT`, `AUTH_RATE_LIMIT_WINDOW_MS`). If that Redis limiter is unavailable, authentication endpoints return HTTP 503 instead of skipping the limit. Invalid login always returns the same `Invalid phone or password` message.

Password reset is simulated. `POST /api/v1/auth/forgot-password` stores an HMAC of a 6-digit OTP in Redis for 120 seconds and writes `Simulated SMS OTP phone=... otp=...` to the application log. Reviewers can retrieve the code from local backend logs or `docker compose --env-file .env -f deploy/apps/docker-compose.yml logs backend`. Simulation stays enabled in Docker even though the container sets `NODE_ENV=production`. No real SMS provider is integrated. The OTP is single-use, limited to 5 failed attempts, and consumed before the password update so concurrent reuse is impossible. If the later password write fails, request a new OTP.

Successful password reset increments `auth:tokenver:{customerId}` in Redis and sets an 8-day expiry on that key. Existing tokens with an older `tv` are rejected. Redis AOF is enabled and the eviction policy is `noeviction`. This does not guarantee revocation after Redis data loss: a missing key is treated as version `0`. If Redis cannot be reached, JWT validation returns HTTP 503 instead of treating the token as version `0`. Password reset returns HTTP 503 when session invalidation fails.

The dashboard token stays in `localStorage`. There are no cookies, refresh tokens or session tables.

To create an optional demonstration customer, set both `DEMO_CUSTOMER_PHONE` and `DEMO_CUSTOMER_PASSWORD` in `.env`, then run `npm run seed`. Seed creates that customer only when the phone is unused. Repeated seed runs do not change an existing customer or password hash.

The dashboard stores the access token in `localStorage` under `orderflow_access_token`. Logout is client-side: it removes the token, clears cached dashboard data and returns to `/login`. There is no logout API or token blacklist. Previously issued tokens stay valid until they expire or a password reset increments the Redis token version.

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

With no process-mode flag, the backend starts API-only (equivalent to `--backend`). Worker-only modes do not start the business HTTP API. Each process still exposes a dedicated Prometheus `/metrics` listener. Several standalone worker flags can be combined. `--all`, `--backend` and `--worker` must be used alone, and unknown flags stop startup. `PHYSICAL_RECOVERY_ENABLED` defaults to `false` in code; the provided `.env.example` and local `.env` set it to `true`.

```bash
npm run dev:backend                 # API only (default)
npm run dev:backend --backend
npm run dev:backend --worker
npm run dev:backend --all
npm run dev:backend --worker-outbox
npm run dev:backend --worker-payment
npm run dev:backend --worker-digital
npm run dev:backend --worker-subscription
npm run dev:backend --worker-physical
npm run dev:backend --worker-recovery
```

The development commands use the native NestJS CLI TypeScript watch builder
with standard Node.js tracing preloads. The root `npm run dev:backend --flag`
form works because the app-mode parser reads npm's `npm_config_*` values;
`npm run dev:backend -- --flag` forwards the argument explicitly. Both are
supported. With `deleteOutDir: false`, concurrent instances avoid deleting each
other's output, but the shared build output is not guaranteed to be race-free.

```bash
node backend/dist/main.js --worker-payment
node backend/dist/main.js --worker-digital
node backend/dist/main.js --worker-subscription
node backend/dist/main.js --worker-outbox --worker-recovery
node backend/dist/main.js --worker
```

### Commands

From the repository root (public commands):

| Category | Commands | Purpose |
| --- | --- | --- |
| Install | `npm run install:all` | Install backend and frontend dependencies; for reproducible installs use `npm ci --prefix backend` and `npm ci --prefix frontend-app` |
| Development | `npm run dev:backend -- --all`, `npm run dev:frontend-app`, `npm run dev:all` | Start API/workers with flags, dashboard, or API-only plus dashboard |
| Build and check | `npm run build`, `npm run lint`, `npm run test`, `npm run test:e2e` | Build and lint both packages; run backend unit or E2E tests |
| Database | `npm run seed` | Run the development migration preflight and seed sample data |
| Infrastructure | `npm run infra:init`, `infra:up`, `infra:down`, `infra:logs`, `infra:status`, `infra:restart` | Prepare and manage data services |
| Monitoring | `npm run monitoring:up`, `monitoring:down`, `monitoring:logs`, `monitoring:status`, `monitoring:restart` | Manage optional observability services |
| Application containers | `npm run app:up`, `app:down` | Start or stop the API, workers and frontend containers |
| Load testing | `npm run test:load -- smoke` (also `normal`, `stress`, `spike`, `idempotency`, `inventory`, `e2e`) | Run one native k6 scenario; requires a separate k6 installation |

Internal root scripts: `predev:backend` and `preseed` run the development-only migration preflight automatically before their public commands. `network:ensure` creates the shared Docker network for the relevant `up` commands. Run `npm run prisma:deploy --prefix backend` for an explicit migration deployment, or `npm run db:seed --prefix backend` for a direct backend seed without the root preflight. A dashboard-only production build is `npm run build --prefix frontend-app`.

Inside `backend/`:

| Command | Description |
| --- | --- |
| `npm run start:dev` | NestJS TypeScript watch mode. Defaults to API-only when no process-mode flag is passed. |
| `npm run start:dev:worker-<name>` | Watch mode for one worker |
| `npm run start -- <flag>` | Run the compiled build |
| `npm run build` / `lint` / `typecheck` | Build and static checks |
| `npm run test` | Unit tests |
| `npm run test:e2e` | End-to-end tests (requires running infrastructure; current config targets the shared `orderflow` database and Redis DB `0` with metrics/tracing disabled — use a disposable database if you do not want test records in development data) |
| `npm run prisma:generate` | Generate the Prisma client |
| `npm run prisma:migrate` / `prisma:deploy` | Create or apply migrations |
| `npm run db:seed` | Insert idempotent development seed data |

After the infrastructure is up, development mode can deploy pending migrations and seed in one command:

```bash
npm run seed
```

Running the seed again does not duplicate customers or products and does not reset inventory counters.

`POST /api/v1/seed-data` is public and does not require a Bearer token. It accepts `customerCount`, `productCount`, `orderCount` (defaults 100/40/300) and `clearExistingData` (default false), then asynchronously appends Persian automotive demonstration data through the existing customer, product and order workflows. `GET /api/v1/seed-data/status` reports progress and the last result. A destructive reset requires a direct loopback request plus `X-Confirm-Reset: true`; forwarded IP headers are not trusted. Concurrent generation returns HTTP 409 and repeated calls are rate limited. Full payment and fulfillment across all 14 tables needs a process that is running the workers, such as `--all`.

### Environment and local infrastructure

All configuration lives in the root `.env` file. See [`.env.example`](.env.example) for every variable. Variables already set in the environment override the file, and the application refuses to start when required values are missing or invalid. The current `.env.example` uses fixed local demonstration credentials (`orderflow` for local services and the local Grafana account) and a fixed development JWT secret; `infra:init` only auto-generates values for entries that are blank or still set to `change-me`. Replace these values for any non-local deployment.

RabbitMQ uses the default vhost `/`. `RABBITMQ_VHOST` exists in `.env.example`/validation for compatibility, but the current configuration fixes the connection vhost to `/`.

| Service | Default port |
| --- | --- |
| HTTP API | `3000` |
| PostgreSQL | `5432` |
| Redis | `6379` |
| RabbitMQ | `5672` |
| RabbitMQ management UI | [`15672`](http://localhost:15672) |

Infrastructure ports bind to `127.0.0.1` by default. Sign in to the RabbitMQ management UI with `RABBITMQ_USER` and `RABBITMQ_PASSWORD` from `.env`. The infrastructure Compose file is [`deploy/infra/docker-compose.yml`](deploy/infra/docker-compose.yml) and reads credentials from the root `.env`.

PostgreSQL and RabbitMQ store their credentials in their volumes on first start. If you change those passwords later, update them inside the service before running `npm run infra:up`:

```bash
docker exec -it orderflow-postgres psql -U orderflow -c '\password orderflow'
docker exec orderflow-rabbitmq rabbitmqctl change_password orderflow '<new password>'
```

Physical recovery can be enabled on `--all`, `--worker` or on the standalone recovery worker:

```bash
PHYSICAL_RECOVERY_ENABLED=true npm run start --prefix backend -- --all
PHYSICAL_RECOVERY_ENABLED=true npm run start --prefix backend -- --worker
PHYSICAL_RECOVERY_ENABLED=true npm run start --prefix backend -- --worker-recovery
```


The default Compose deployment runs one API and one unified worker process. Each process uses `POSTGRES_POOL_MAX=10` by default, so the default connection budget is about 20 plus administration. Pool acquisition defaults to 5 seconds. `PHYSICAL_RECOVERY_ENABLED` defaults to `false` in code and `true` in `.env.example`. The shared local database is `orderflow`, Redis DB is `0`, and RabbitMQ vhost is `/`.

## Monitoring & Observability

Monitoring is optional. OrderFlow runs without it. `infra:up` and `dev:all` do not start Prometheus, Grafana, the OpenTelemetry Collector or Jaeger.

The stack lives in [`deploy/monitoring/`](deploy/monitoring/) and is managed as a separate Compose project, independent of the application and data-store Compose projects. All monitoring containers join the single shared external `orderflow-network` (created automatically by `monitoring:up`, `infra:up` or `app:up` when missing) and read ports and Grafana credentials from the root `.env`. There is no separate monitoring network.

| Service | Role | URL |
| --- | --- | --- |
| Prometheus | Pulls metrics every 15 seconds and keeps 15 days of samples | [`http://localhost:9090`](http://localhost:9090) |
| Grafana | Dashboards and data-source UI. Prometheus is the default data source. OrderFlow dashboards are provisioned automatically. | [`http://localhost:3002`](http://localhost:3002) |
| OpenTelemetry Collector | Receives OTLP traces and forwards them to Jaeger | gRPC `4317`, HTTP `4318` |
| Jaeger | Stores traces in memory and serves the trace UI | [`http://localhost:16686`](http://localhost:16686) |

```bash
npm run monitoring:up
npm run monitoring:status
npm run monitoring:status
npm run monitoring:logs
npm run monitoring:down
```

Stopping monitoring does not stop the API, workers, frontend, PostgreSQL, Redis or RabbitMQ. Named volumes `orderflow-prometheus-data` and `orderflow-grafana-data` keep Prometheus samples and Grafana state across restarts. Jaeger uses in-memory storage, so traces disappear when that container is recreated.

Prometheus scrapes itself, RabbitMQ on `rabbitmq:15692`, and OrderFlow application processes. The default RabbitMQ `/metrics` endpoint is aggregated, so per-queue series come from `/metrics/per-object`. Port `15692` stays on the Docker network and is not published to the host. The existing `rabbitmq_prometheus` plugin is already enabled.

### Application metrics

Each OrderFlow process owns one Prometheus registry and a lightweight Node.js HTTP listener that serves only `GET /metrics`. Workers keep using a NestJS application context; they do not start the business API just to expose metrics. The `--all` and `--worker` processes each create a single listener. Recording failures are logged and never change order, payment or fulfillment outcomes. Prometheus is not contacted during business operations.

When `METRICS_PORT` is unset (the default in `.env.example` and local `.env`), the listener binds an ephemeral port (`listen(0)`). After the port is allocated, the process atomically writes one Prometheus file-SD target JSON under `deploy/monitoring/prometheus/targets/` containing the target and labels such as `execution_mode`, `service_name`, `process`, `instance`, `pid` and `process_start_time`. Startup removes target files whose recorded PID is no longer alive; graceful shutdown removes the process's own file. Prometheus in local mode reloads that directory every 5 seconds, so no fixed local ports or Prometheus restart are needed. Set `METRICS_PORT` explicitly only when you need a stable local port.

Local `.env` binds `METRICS_HOST=0.0.0.0` so the Prometheus container can scrape host processes through `host.docker.internal`. That listener is reachable on the machine's interfaces; keep it off untrusted networks. The in-code default remains `127.0.0.1` when the variable is omitted. Docker Compose sets `METRICS_HOST=0.0.0.0` and `METRICS_PORT=9100` in every application container. Worker metrics ports stay unpublished; Prometheus scrapes them on `orderflow-network`.

```bash
# Read the registered target address (or use the port logged at startup, or set METRICS_PORT explicitly)
cat deploy/monitoring/prometheus/targets/*.json
curl -sS http://127.0.0.1:<registered-port>/metrics | head
```

Disable application metrics with `METRICS_ENABLED=false`. The process then skips the listener and recording.

Outbox database gauges are collected only by a process that runs the outbox worker (`--all`, `--worker` or `--worker-outbox`). If several outbox collectors run, aggregate with `max by (status) (orderflow_outbox_events)` so a database-wide count is not summed twice. Snapshot refresh failures set `orderflow_metrics_snapshot_success` to `0` and keep the last successful gauge values.

### Local and Docker scraping

Prometheus runs in Docker, so `localhost` inside that container is not the host.

- Local development: use `MONITORING_MODE=local` (already set in `.env.example`). Prometheus uses [`deploy/monitoring/prometheus/prometheus.yml`](deploy/monitoring/prometheus/prometheus.yml), which discovers OrderFlow processes through `file_sd_configs` over `deploy/monitoring/prometheus/targets/*.json`; this covers `--all`, `--worker` and any standalone worker flags automatically. The old static `prometheus.local-physical.yml` example is not used by the current local config.
- Docker deployment: set `MONITORING_MODE=docker`. With `MONITORING_WORKER_MODE=unified`, Prometheus uses [`prometheus.docker.yml`](deploy/monitoring/prometheus/prometheus.docker.yml) to scrape `backend:9100` and `worker:9100`. For individual workers, disable `worker`, enable the required preserved services in [`deploy/apps/docker-compose.yml`](deploy/apps/docker-compose.yml), set `MONITORING_WORKER_MODE=independent`, and list exactly those service names in `MONITORING_WORKER_SERVICES` (comma-separated). Prometheus uses [`prometheus.docker-independent.yml`](deploy/monitoring/prometheus/prometheus.docker-independent.yml) and generates targets only for that list. Run `npm run monitoring:up` after changing the environment so Compose recreates Prometheus. Keep the active worker services and target list in sync; do not run both worker configurations together. Prometheus selects one local or Docker scrape file, so the modes do not duplicate application scrapes.

Inspect targets at [`http://localhost:9090/targets`](http://localhost:9090/targets) or:

```bash
curl -sS http://127.0.0.1:9090/api/v1/targets
```

Example queries:

```promql
sum(rate(orderflow_http_requests_total[5m]))
histogram_quantile(0.95, sum by (le) (rate(orderflow_http_request_duration_seconds_bucket[5m])))
sum by (product_type, outcome) (increase(orderflow_fulfillment_outcomes_total[5m]))
sum by (outcome) (increase(orderflow_payment_outcomes_total[5m]))
sum by (status) (orderflow_outbox_events)
rabbitmq_queue_messages{job="rabbitmq-per-object", vhost="/"}
```

When several processes export the same database-wide outbox gauge, add a collector filter or `max by (status)`.

Metric labels stay bounded: HTTP method, normalized route templates such as `/api/v1/orders/:id`, status code, worker, product type, outcome and a finite reason set. Order IDs, customer IDs, raw URLs, emails, phone numbers and exception messages stay in Pino logs.

If Prometheus or Grafana is stopped, the API and workers continue. `/metrics` remains available from each process. PostgreSQL stays the source of truth for orders, payments and inventory. Counters can under-count if a process crashes after a commit and before recording; they are operational signals, not a financial ledger.

### Distributed tracing

Each OrderFlow process starts one OpenTelemetry SDK before NestJS loads instrumented libraries. Spans leave the process over OTLP HTTP. The Collector is the only telemetry ingress and forwards traces to Jaeger. Applications do not send traces directly to Jaeger.

```text
OrderFlow SDK -> OTLP HTTP :4318 -> Collector -> OTLP gRPC -> Jaeger :4317 -> Jaeger UI / Grafana
```

Local `.env` uses `TRACING_ENABLED=true` and `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT=http://127.0.0.1:4318/v1/traces`. Docker Compose overrides the endpoint to `http://otel-collector:4318/v1/traces`. Sampling is `parentbased_traceidratio` with `OTEL_TRACES_SAMPLER_ARG=1.0` for the local demonstration. Production can lower that ratio. Timeouts and batch delays are milliseconds.

Service names:

| Process | Service name |
| --- | --- |
| `--backend` | `orderflow-api` |
| `--all` | `orderflow-all` |
| `--worker` | `orderflow-all` |
| `--worker-payment` | `orderflow-worker-payment` |
| `--worker-digital` | `orderflow-worker-digital` |
| `--worker-subscription` | `orderflow-worker-subscription` |
| `--worker-physical` | `orderflow-worker-physical` |
| `--worker-outbox` | `orderflow-worker-outbox` |
| `--worker-recovery` | `orderflow-worker-recovery` |

In `--all` and `--worker`, one SDK instance covers the in-process workers. Span attribute `orderflow.worker.role` distinguishes payment, digital, subscription, physical, outbox and recovery work.

HTTP server spans use normalized routes such as `POST /api/v1/orders` and `GET /api/v1/orders/:id`. Incoming W3C `traceparent` is honored. Health and `/metrics` requests are excluded. Trace context is stored in the existing outbox JSON payload as `traceContext` and stripped before RabbitMQ publication. RabbitMQ messages carry `traceparent` and optional `tracestate` headers. Historical outbox rows without context start a new trace at `outbox.publish`.

Pino logs include `trace_id` and `span_id` when an active span exists. Passwords, OTP values, JWTs, authorization headers, cookies, request bodies, phone numbers and emails are not exported as span attributes. PostgreSQL spans record the SQL verb only. Redis spans record the command name only.

Tracing is best-effort. Collector or Jaeger downtime does not fail readiness or business transactions. Spans can be dropped during sampling, queue saturation, exporter timeout, process crash, or a monitoring outage. Jaeger in this stack stores traces in memory.

Inspect traces at [`http://localhost:16686`](http://localhost:16686). Grafana provisions the Jaeger data source. Search by service name, operation name, Trace ID, or the `order.id` tag. Pino logs include `trace_id` for manual correlation with Jaeger. See [`docs/distributed-tracing-report.md`](docs/distributed-tracing-report.md).

Disable tracing with `TRACING_ENABLED=false`. Metrics stay on `prom-client`; OpenTelemetry metrics export is disabled.

### Grafana dashboards

Grafana loads four operational dashboards from [`deploy/monitoring/grafana/dashboards/`](deploy/monitoring/grafana/dashboards/) into the OrderFlow folder. No manual import is required. Default time range is the last hour and the default refresh is 10 seconds. Sign in with `GRAFANA_ADMIN_USER` and `GRAFANA_ADMIN_PASSWORD` from `.env`.

| Dashboard | UID | URL |
| --- | --- | --- |
| OrderFlow \| API Overview | `orderflow-api-overview` | [`http://localhost:3002/d/orderflow-api-overview`](http://localhost:3002/d/orderflow-api-overview) |
| OrderFlow \| RabbitMQ & Workers | `orderflow-rabbitmq-workers` | [`http://localhost:3002/d/orderflow-rabbitmq-workers`](http://localhost:3002/d/orderflow-rabbitmq-workers) |
| OrderFlow \| Business Operations | `orderflow-business-operations` | [`http://localhost:3002/d/orderflow-business-operations`](http://localhost:3002/d/orderflow-business-operations) |
| OrderFlow \| System Resources | `orderflow-system-resources` | [`http://localhost:3002/d/orderflow-system-resources`](http://localhost:3002/d/orderflow-system-resources) |

These dashboards show operational rates, errors, latency, queue depth, worker outcomes and process resources. They are not a financial ledger. PostgreSQL remains the source of truth for orders, payments and inventory. The Persian RTL application at [`http://localhost:3001`](http://localhost:3001) is the customer-facing demonstration dashboard and is separate from these Grafana views.

`$job` lists currently healthy OrderFlow scrape jobs, so a local `--all` or `--worker` process, optional standalone workers, and either Docker worker configuration can use the same dashboard JSON. RabbitMQ monitoring uses only the default vhost `/`; test isolation uses run-scoped queue and exchange names. See [`docs/grafana-dashboards-report.md`](docs/grafana-dashboards-report.md).

| Variable | Default |
| --- | --- |
| `MONITORING_MODE` | `local` for host apps; `docker` for container apps |
| `MONITORING_WORKER_MODE` | `unified` for the default Docker worker; `independent` for the six optional services |
| `PROMETHEUS_PORT` | `9090` |
| `GRAFANA_PORT` | `3002` |
| `GRAFANA_ADMIN_USER` | `admin` |
| `GRAFANA_ADMIN_PASSWORD` | local demonstration password in `.env.example` |
| `JAEGER_PORT` | `16686` |
| `OTEL_GRPC_PORT` | `4317` |
| `OTEL_HTTP_PORT` | `4318` |
| `INFRA_BIND_ADDRESS` | `127.0.0.1` |
| `METRICS_ENABLED` | `true` |
| `METRICS_HOST` | `127.0.0.1` in code; local `.env` uses `0.0.0.0` so Docker Prometheus can scrape host processes |
| `METRICS_PORT` | unset locally, so each process binds an ephemeral port and registers it via file-SD; Docker Compose sets `9100` |
| `METRICS_SNAPSHOT_INTERVAL_MS` | `15000` |
| `TRACING_ENABLED` | `true` |
| `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT` | `http://127.0.0.1:4318/v1/traces` locally; Docker Compose uses `http://otel-collector:4318/v1/traces` |
| `OTEL_TRACES_SAMPLER` | `parentbased_traceidratio` |
| `OTEL_TRACES_SAMPLER_ARG` | `1.0` locally |
| `OTEL_EXPORTER_OTLP_TIMEOUT` | `5000` milliseconds |
| `OTEL_BSP_MAX_QUEUE_SIZE` | `2048` spans |
| `OTEL_BSP_MAX_EXPORT_BATCH_SIZE` | `512` spans |
| `OTEL_BSP_SCHEDULE_DELAY` | `1000` milliseconds |
| `OTEL_BSP_EXPORT_TIMEOUT` | `5000` milliseconds |

See [`docs/monitoring-infrastructure-report.md`](docs/monitoring-infrastructure-report.md) for Phase 1, [`docs/application-metrics-report.md`](docs/application-metrics-report.md) for application metrics, [`docs/distributed-tracing-report.md`](docs/distributed-tracing-report.md) for distributed tracing, and [`docs/grafana-dashboards-report.md`](docs/grafana-dashboards-report.md) for Grafana dashboards. Those dated reports preserve historical phase measurements; where they describe fixed local metrics ports or static local Prometheus targets, the current dynamic file-SD behavior documented in this README and [`docs/architecture.md`](docs/architecture.md) applies.

## Testing & Benchmark Results

The latest [load report](docs/load-testing-report.md) used an Apple M4 laptop (10 logical CPUs, 24 GB RAM), Node 22.22.3, k6 2.4.0, Docker Desktop, PostgreSQL `orderflow`, Redis DB 0, RabbitMQ `/` and one `--all` backend with a 10-connection Prisma pool. Local load-only rate limits were raised. These are observations, not production capacity or SLA claims. Expected simulated declines, insufficient stock and the deliberate idempotency conflict are not unexpected HTTP failures.

| Latest scenario | Requests | RPS | HTTP p50 / p95 / p99 (ms) | Outcome |
| --- | ---: | ---: | ---: | --- |
| Smoke | 12 | 10.11 | 4.22 / 22.28 / 29.12 | 9/9 checks |
| Normal, stable run | 16,900 | 70.25 | 14.30 / 112.18 / 233.46 | 0% unexpected errors |
| Stress, up to 200 VUs | 64,853 | 179.87 | 64.81 / 294.49 / 503.59 | 0% unexpected errors; 169.15 s outbox drain |
| Spike | 11,562 | 95.93 | 21.23 / 98.53 / 130.28 | 0% unexpected errors |
| Idempotency, 100-way burst | 108 | 20.88 | 118.88 / 165.91 / 168.20 | 1 create, 99 replays, 1 expected conflict |
| Inventory, 100-way burst | 206 | 12.36 | 15.85 / 219.94 / 226.97 | 15 confirmed units from stock 15; no negative stock |
| End-to-end, four order types | 19 | 8.95 | 13.46 / 25.84 / 40.25 | 3 completed, 1 expected payment failure |

The two earlier normal-load attempts exceeded their unexpected-error threshold during simultaneous shared-infrastructure restarts (1.15% and 2.14%); the initiator was not identified. They are retained in the full report, not folded into the stable result. Sustained stress saturated the shared 10-connection pool and built roughly 9,300 pending outbox events. Split workers were not benchmarked.

| Existing verification evidence | Recorded result and limit |
| --- | --- |
| Final clean-copy verification (1 January 2027) | The backend unit suite passed **311/311** (51 files). The backend E2E suite passed **182/182** (34 files) against disposable PostgreSQL, Redis and RabbitMQ, for **493/493** current test passes. E2E configuration fixes the database name to `orderflow`; use an isolated server or container and set `POSTGRES_DB=orderflow` for both migration setup and tests. Never run E2E against shared development infrastructure: test cleanup can delete `processed_messages` by consumer name. |
| Static checks/builds | Backend and frontend typecheck, lint and local production builds passed in the clean copy. The frontend build generated 22 static pages; That earlier Docker build was blocked by container-side npm registry timeout; the later isolated build succeeded. |
| Dependency vulnerability checks (1 January 2027) | Read-only `npm audit --prefix backend --json` and `npm audit --prefix frontend-app --json` both exited 0 and reported **0 vulnerabilities** in every severity category. This verifies npm dependency audit results, not a full application security audit. Historical findings remain in the [reliability report](docs/final-reliability-verification.md). |
| Clean source | Both `npm ci` installs, Prisma generation, consolidated migration deployment, repeated seed and the 9/9 k6 smoke checks passed against disposable infrastructure. In that earlier attempt, Docker image builds failed when container-side `npm ci` timed out contacting npmjs.org; a later isolated run verified Docker startup. |
| Live resilience | Phase 4 Redis, RabbitMQ and PostgreSQL outages; payment worker and outbox termination; valid duplicate delivery; shutdown and expired-lease recovery passed their recorded checks. PostgreSQL outage produced an `/auth/me` 500. |
| Frontend | Phase 5 production browser review passed for reviewed routes after hydration/image fixes. Global Events page still returned 404; cancel-dialog UI was mocked, not a live cancellation execution. |

Native k6 scenarios live in [`load-tests/`](load-tests/README.md). k6 is a standalone binary (not an npm dependency); install it separately, for example `brew install k6`. No application code, schema, or runtime dependency changes are required.

| Scenario argument | Scenario |
| --- | --- |
| `smoke` | 1-VU functional/contract smoke check |
| `normal` | Mixed 50-VU load profile |
| `stress` | Ramp to 200 VUs |
| `spike` | Baseline 10 VUs with a 100-VU spike |
| `idempotency` | 100 concurrent creates sharing one `Idempotency-Key` + conflict check |
| `inventory` | 100 concurrent physical orders against stock `15` |
| `e2e` | DIGITAL / SUBSCRIPTION / PHYSICAL / MIXED order lifecycle timings |

Run with `npm run test:load -- <scenario> [k6 options]`. Options after the scenario are passed to `k6 run`; existing environment variables and scenario thresholds are unchanged.

Arguments: `BASE_URL` (default `http://localhost:3000/api/v1`), optional `PHONE`/`PASSWORD` (otherwise a unique customer is signed up in setup), `VUS`, `DURATION`, and `MAX_VUS`. The current suite targets the shared API and shared resources (PostgreSQL `orderflow`, Redis DB `0`, RabbitMQ vhost `/`) and creates uniquely named test data; it never resets, truncates or flushes shared state. Run scenarios sequentially. High-concurrency profiles need temporarily raised rate limits in the target backend process (for example `ORDER_CREATE_RATE_LIMIT=10000`), and smoke stays below the default order-create limit. Thresholds, expected business-failure classification, read-only SQL invariant checks and limitations are documented in [`load-tests/README.md`](load-tests/README.md). Measured results, including earlier interrupted attempts and the archived isolated benchmark, are in [`docs/load-testing-report.md`](docs/load-testing-report.md); the archived isolated setup is historical because the current configuration fixes the RabbitMQ vhost to `/`.

```bash
# Against the running shared backend on port 3000
BASE_URL=http://localhost:3000/api/v1 npm run test:load -- smoke
BASE_URL=http://localhost:3000/api/v1 npm run test:load -- normal
```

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

### Accepted MVP/demo decisions

- Authenticated users share a demonstration dashboard and cross-customer visibility; no customer-level isolation or complete RBAC exists. Shared operational endpoints follow the same model. These choices are for controlled evaluation, not production data.
- Payment, shipping and SMS are simulated. OTP codes are logged for local evaluation. Local `.env.example` contains demonstration credentials and a development JWT secret; replace them outside the controlled demo.
- Successful fulfillment actions remain after partial failure. No automatic refund, financial compensation or release of a confirmed shipment exists. Cancellation is limited to unpaid, unstarted orders; manual retry is limited to eligible paid failed items.
- The seed API is public for evaluator convenience, subject to rate limiting, concurrent-generation rejection and loopback-plus-confirmation for destructive reset.
- Final verification used one shared PostgreSQL `orderflow` database, Redis DB 0 and RabbitMQ default vhost `/`. Dependency remediation has been scoped to npm vulnerability findings rather than a full production security audit.

### Technical limits and observed behavior

- Dead-letter queues require manual inspection/replay. There is no global order-events list API; per-order event history is available through order detail. The dashboard Events page therefore returns 404.
- Jaeger uses in-memory trace storage. Dashboard cache may briefly lag. Redis token-version loss can restore version-zero JWT validity; localStorage tokens remain exposed to XSS.
- Pending-fulfillment recovery emitted redundant outbox requests under backlog (122 in the Phase 4 failure run, 57 during the latest stress drain). Consumers deduplicated effects, but this amplifies traffic.
- In the latest 200-VU stress run, the 10-connection pool and outbox relay were bottlenecks. The local measurements do not establish split-deployment or production capacity.
- During PostgreSQL outage, `/auth/me` returned a generic HTTP 500 rather than a dependency-specific 503. Two interrupted load attempts coincided with coordinated infrastructure restarts whose initiator was not identified.
- Physical lease effects were covered by E2E tests but not re-injected in the Phase 4 live outage run; the frontend cancellation dialog was checked with a mocked pending order.

Before production use, add resource authorization/RBAC, secrets management, provider-backed idempotent payments and refunds, shipping/SMS integrations, durable trace storage, DLQ operations, stronger deployment isolation, and load-tuned pools/outbox capacity. These are future requirements, not claims of implemented behavior.

### Current deployment verification (1 January 2027)

An isolated source-only copy with disposable Docker names, ports, network, volumes, and databases verified both local host processes and Docker containers. The Docker backend, frontend, and migration images built using `node:22-bookworm-slim` with `--pull=false`. The one-off Docker migration and seed completed against a fresh database. Local file discovery scraped an API plus a unified host worker, then an API plus six independent host workers, with all active targets UP. Docker Prometheus scraped the API and unified worker, then the API and six independent workers, with all active targets UP and no disabled worker targets. Grafana provisioned both datasources and four dashboards. Jaeger received cross-service traces spanning the API, outbox, payment, digital, subscription, and physical workers. The k6 smoke passed 9/9 in local, unified Docker, and independent Docker modes; the independent Docker end-to-end scenario created four orders with three completed and one expected simulated payment failure. These checks do not replace the historical full unit/E2E suites or a production load test.

### Earlier verification gaps (historical)

The following bullets record the earlier clean-copy run and are superseded for deployment checks by the current isolated verification above.

- In the earlier clean-copy verification, the backend E2E suite passed 182/182 tests against disposable PostgreSQL, Redis and RabbitMQ containers. Do not run it against a shared database: its cleanup can delete processed-message records.
- Earlier clean-source Docker image builds reached `npm ci` inside both build containers but failed with `EIDLETIMEOUT` while contacting `registry.npmjs.org`. Historical Docker builds passed, but they do not verify the latest clean copy or Docker application startup.
- The consolidated initial migration was applied and catalog-compared with the original 14-migration chain in isolated temporary databases, and `prisma migrate deploy` succeeded through the development seed command in a disposable database. In that earlier run, clean-copy Docker deployment and reconciliation of any populated database's historical `_prisma_migrations` records remain unverified.
- Fresh-copy Prometheus file-SD discovery was verified after removing the generated targets directory: the API and a separately started payment worker registered targets that Prometheus scraped successfully. Grafana datasource provisioning and Jaeger trace ingestion were also verified against disposable monitoring containers.
- Development startup modes and compiled production API shutdown were independently confirmed against disposable infrastructure. Docker application shutdown was unverified in that earlier run because the image builds did not complete.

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
├── docs/                      # Architecture notes, reports and assets
├── load-tests/                # Native k6 scenarios, helpers and documentation
└── scripts/init-infra.sh
```

Read the [architecture notes](docs/architecture.md) for details on process roles, payment processing, the transactional outbox, messaging, locking and graceful shutdown.

### Detailed reports and historical evidence

[`docs/architecture.md`](docs/architecture.md) is the current technical design reference. The remaining documents are dated verification reports that preserve their measured results, failures and limitations at the time of each phase:

| Document | Scope |
| --- | --- |
| [`docs/monitoring-infrastructure-report.md`](docs/monitoring-infrastructure-report.md) | Phase 1 monitoring stack setup (historical snapshot; later phases added application metrics, tracing and dashboards) |
| [`docs/application-metrics-report.md`](docs/application-metrics-report.md) | Phase 2 `prom-client` metrics (historical measurements; current local discovery is dynamic file-SD) |
| [`docs/distributed-tracing-report.md`](docs/distributed-tracing-report.md) | Phase 3 OpenTelemetry tracing (historical measurements; E2E isolation statements describe that phase) |
| [`docs/grafana-dashboards-report.md`](docs/grafana-dashboards-report.md) | Phase 4 dashboards (historical measurements; current local targets use dynamic ports) |
| [`docs/pre-submission-hardening-report.md`](docs/pre-submission-hardening-report.md) | Hardening audit outcomes and fixes (historical snapshot; later observability phases supersede deferred items) |
| [`docs/final-reliability-verification.md`](docs/final-reliability-verification.md) | Phase 7 clean source verification, Phase 4 live failure/resilience and Phase 5 frontend review at the top, followed by the earlier Phase 1 baseline verification (historical) |
| [`docs/load-testing-report.md`](docs/load-testing-report.md) | Latest Phase 3 shared-resource load run at the top, followed by the archived isolated benchmark (historical) |
