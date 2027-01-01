# Architecture

OrderFlow is a modular monolith. `src/main.ts` is the only entry point and `AppModule` is the only root module. CLI flags decide which parts of the application a process runs.

```text
backend/src/
  common/          process mode, environment validation, HTTP setup
  database/        Prisma schema, generated client and PrismaService
  infrastructure/  Redis, RabbitMQ, outbox and observability
  modules/         one folder per business capability
```

## Process modes

CLI flags decide which parts of the application a process runs. `src/common/app-mode.ts` parses process arguments and npm's `npm_config_*` flags.

- No mode flag starts the HTTP API only (equivalent to `--backend`). API-only mode does not consume RabbitMQ messages or run recovery cron jobs.
- `--all` starts the HTTP API and every worker: payment, digital, subscription, physical, outbox and recovery.
- `--worker` starts every worker in one process without the HTTP API: payment, digital, subscription, physical, outbox and recovery.
- Standalone `--worker-*` flags remain available and can be combined; the standalone form starts only the selected workers without the HTTP API.
- `--backend` starts the HTTP API only.
- `--all`, `--backend` and `--worker` must be used alone; combining them with another process-mode flag fails startup. Unknown flags also fail startup.

The physical consumer starts in `--all`, `--worker` and `--worker-physical`. Physical recovery in the recovery worker is separately gated by `PHYSICAL_RECOVERY_ENABLED` (default `false` in code; `.env.example` sets `true` for local development).

Each consumer queue and recovery cron is registered once in a process. When the backend role is enabled the app starts with `NestFactory.create()`. Otherwise it starts with `NestFactory.createApplicationContext()` and opens no HTTP port.

`ScheduleModule` is registered only when at least one worker is enabled. Consumers and scheduled jobs must be gated on their own role inside their feature module:

```ts
@Module({
  providers: [
    OutboxService,
    ...(isWorkerEnabled(Worker.OUTBOX) ? [OutboxPublisherService] : []),
  ],
})
export class OutboxModule {}
```

## Feature modules

Business modules live in `src/modules/<plural-name>/` and are registered in `AppModule`. Each module exports its service for other modules and registers its controller only when the backend role is enabled:

```ts
@Module({
  controllers: isBackendEnabled() ? [OrdersController] : [],
  providers: [OrdersService, OrderFinalizationService, OrderRetryService, OrderCancelService],
  exports: [OrdersService, OrderFinalizationService, OrderRetryService, OrderCancelService],
})
export class OrdersModule {}
```

Controllers stay thin and delegate business logic to services. Request and response DTOs go in the module's `dto/` folder.

## Swagger

Every module that exposes HTTP endpoints keeps its API documentation in `<module>.swagger.ts`. Compose operation descriptions, examples and response documentation with `applyDecorators()`, then apply the resulting decorator in the controller. Property-level documentation may stay on DTO classes. Infrastructure and worker-only modules have no Swagger file.

The OpenAPI document is served as Swagger UI at `/api/v1/docs-swagger` and as a Scalar API reference at `/api/v1/docs-scalar`. Swagger includes Bearer authentication so protected endpoints can be called from the Authorize dialog.

## Authentication

`AuthModule` is registered only when the HTTP backend is enabled. Worker processes do not load HTTP authentication. A global JWT guard requires a Bearer access token unless the handler is marked `@Public()`. Public HTTP endpoints are `GET /api/v1`, signup, login, forgot-password, reset-password, health checks (`/api/v1/health`, `/health/live`, `/health/ready`), `POST /api/v1/seed-data`, `GET /api/v1/seed-data/status`, and the local API docs (`/api/v1/docs-swagger`, `/api/v1/docs-scalar`). All other HTTP APIs require a valid Bearer token and share the same authenticated demonstration dataset.

The effective public seed-data handler is `AppController` (`POST /api/v1/seed-data` returns HTTP 202 and runs asynchronously; `GET /api/v1/seed-data/status` reports progress). A destructive reset (`clearExistingData: true`) additionally requires a direct loopback peer address and `X-Confirm-Reset: true`; forwarded headers are not trusted. `SeedDataController` is not registered by the current root module.

Signup requires first name, last name, phone and password. It hashes the password with Argon2id, creates the customer through `CustomersService`, and returns an access token. Login uses phone and password, verifies the hash, and rejects customers that have no password. The JWT uses HS256, expires according to `JWT_EXPIRES_IN` (maximum `7d`), and carries the customer ID in `sub` plus the Redis token version in `tv`. The guard verifies signature, algorithm and expiration, confirms that the customer still exists, then compares `tv` with `auth:tokenver:{customerId}`. A missing Redis key is version `0`. Redis errors return HTTP 503. Password reset increments the version and expires the key after 8 days. Redis data loss can restore version `0` and is not treated as durable revocation.

Forgot-password stores a hashed OTP in Redis and logs a simulated code. Reviewers retrieve it from application logs (`Simulated SMS OTP`). Simulation is enabled in local development, compiled runs and Docker. The OTP is consumed atomically before the password hash is written. A later password-update failure requires a new OTP. Auth rate limits fail closed with HTTP 503 when Redis is unavailable. Order-creation rate limiting still fails open because PostgreSQL protects idempotency.

This is authentication for a shared demonstration dashboard. Authenticated customers can read and operate the same synthetic data. There are no roles, permissions or tenant isolation. Do not treat this access model as suitable for production customer data.

## Order creation and idempotency

`POST /api/v1/orders` requires an `Idempotency-Key` header and a customer ID. A request hash is computed from `customerId` and the items sorted by productId (quantity included), so item ordering does not change the hash. The first lookup is by `(customer_id, idempotency_key)` before product validation; a replay therefore returns the original order even if a product later became inactive or changed price. The response is HTTP 201 for a new order and HTTP 200 for a replay. Reusing the same key with a different request hash returns HTTP 409 and creates nothing.

Creating an order is one PostgreSQL transaction. The server loads the active products, validates quantities (`DIGITAL` and `SUBSCRIPTION` require quantity 1), snapshots product type, price, total amount and purchased subscription duration into `order_items`, and never trusts client prices. Amounts are `BIGINT` whole Toman values. The transaction writes the order, items, payment (`reference = pay_<orderId>`), `ORDER_CREATED` history event and `PAYMENT_REQUESTED` outbox row. No RabbitMQ publish happens in this transaction.

```sql
-- Correctness comes from this constraint, not from the pre-check or process cache:
CREATE UNIQUE INDEX ... ON orders (customer_id, idempotency_key);

BEGIN;
  -- Validate customer and load products; calculate line totals from products.price.
  INSERT INTO orders (id, customer_id, status, total_amount, idempotency_key, request_hash, ...)
  VALUES (gen_random_uuid(), $customerId, 'PENDING', $serverTotal, $key, $sha256, NOW());
  INSERT INTO order_items (...) VALUES ...; -- snapshots price/type/duration, status PENDING
  INSERT INTO payments (id, order_id, amount, status, reference, ...)
  VALUES (gen_random_uuid(), $orderId, $serverTotal, 'PENDING', 'pay_' || $orderId, ...);
  INSERT INTO order_events (...) VALUES (... 'ORDER_CREATED' ...);
  INSERT INTO outbox_events (...) VALUES (... 'PAYMENT_REQUESTED' ...);
COMMIT;
```

Two concurrent first requests with the same key race on the unique index. The loser rolls back its entire transaction, including items, payment, event and outbox row, then loads the winner and returns it as a replay or HTTP 409 when the request hash differs. If the transaction fails for any other reason, nothing is persisted. The Redis rate limiter runs before this transaction and fails open; it is not part of idempotency. `POST /orders` is rate limited by TCP peer address (`ORDER_CREATE_RATE_LIMIT`, default 30 per 60 seconds).

## Outbox

`src/infrastructure/outbox` is shared infrastructure and must not depend on business modules. `OutboxService` is available in every mode. `OutboxPublisherService` is registered only for `--worker-outbox`, `--worker` and `--all`. Events are stored in the `outbox_events` table and move through the `PENDING`, `PROCESSING`, `PUBLISHED` and `FAILED` statuses. `OutboxService.insert()` accepts the active Prisma transaction client so order creation can write the payment-requested event in the same SQL transaction.

Order creation writes the order, items, payment, `ORDER_CREATED` event and `PAYMENT_REQUESTED` outbox row in one PostgreSQL transaction. Publishing to RabbitMQ happens later. That split avoids the dual-write problem: the API never has to commit business data and then hope a broker publish succeeds.

```mermaid
sequenceDiagram
  participant API as Order API
  participant PG as PostgreSQL
  participant Worker as Outbox publisher
  participant MQ as RabbitMQ
  API->>PG: BEGIN order, items, payment, events, outbox
  PG-->>API: COMMIT
  Worker->>PG: Recover expired leases
  Worker->>PG: Claim PENDING rows FOR UPDATE SKIP LOCKED
  PG-->>Worker: PROCESSING rows with ownership tokens
  Worker->>MQ: Publish payment.requested with confirm
  MQ-->>Worker: Ack and no mandatory return
  Worker->>PG: Conditional UPDATE to PUBLISHED
```

### State machine

```mermaid
stateDiagram-v2
  [*] --> PENDING: insert in the order transaction
  PENDING --> PROCESSING: atomic claim
  PROCESSING --> PUBLISHED: confirm and ownership match
  PROCESSING --> PENDING: retryable failure or recovered lease
  PROCESSING --> FAILED: permanent error or attempts exhausted
  PENDING --> FAILED: recovered lease after max attempts
```

### Concurrent claiming

PostgreSQL is the source of truth. Workers do not take Redis locks for outbox claiming. Each Cron tick recovers expired `PROCESSING` leases, then claims work in waves no larger than `OUTBOX_PUBLISH_CONCURRENCY`. `OUTBOX_BATCH_SIZE` is the maximum number of events one tick will process.

```mermaid
flowchart LR
  W1[Worker A] -->|SKIP LOCKED claim| PG[(outbox_events)]
  W2[Worker B] -->|SKIP LOCKED claim| PG
  PG --> A[Rows owned by A]
  PG --> B[Rows owned by B]
```

The claim query uses database time, a fresh UUID ownership token, and a finite lease:

```sql
WITH candidates AS (
  SELECT id
  FROM outbox_events
  WHERE status = 'PENDING'
    AND attempts < $1
    AND (next_retry_at IS NULL OR next_retry_at <= NOW())
  ORDER BY created_at ASC, id ASC
  LIMIT $2
  FOR UPDATE SKIP LOCKED
)
UPDATE outbox_events AS event
SET
  status = 'PROCESSING',
  attempts = event.attempts + 1,
  processing_token = gen_random_uuid(),
  processing_expires_at = NOW() + ($3 * INTERVAL '1 millisecond'),
  updated_at = NOW()
FROM candidates
WHERE event.id = candidates.id
RETURNING event.*;
```

A processing token identifies one claim attempt. It is not a worker identity and is never reused. Successful publication, retry scheduling and terminal failure all update the row only when `status`, `processing_token` and an unexpired lease still match:

```sql
UPDATE outbox_events
SET
  status = 'PUBLISHED',
  published_at = NOW(),
  processing_token = NULL,
  processing_expires_at = NULL,
  next_retry_at = NULL,
  last_error = NULL,
  updated_at = NOW()
WHERE id = $1
  AND status = 'PROCESSING'
  AND processing_token = $2
  AND processing_expires_at > NOW();
```

If that update affects zero rows, the worker logs ownership loss and leaves the current database state untouched.

### Retry, recovery and shutdown

Retryable failures return the event to `PENDING` with exponential backoff and jitter. Unsupported event types and invalid payloads fail permanently. After `OUTBOX_MAX_ATTEMPTS`, the row stays `FAILED` for operational inspection. Failed rows are not deleted.

Expired leases are recovered at the start of each Cron tick. Recoverable rows return to `PENDING`. Exhausted rows become `FAILED`. Valid leases are left alone. Startup does not reset `PROCESSING` rows.

The publisher pauses new claims while RabbitMQ is unavailable, so attempts are not burned during a broker outage. On shutdown it stops the Cron job, stops claiming, waits up to `OUTBOX_SHUTDOWN_TIMEOUT_MS` for in-flight publications, then lets unfinished leases expire naturally.

Local Cron overlap protection (`waitForCompletion` plus a process-local guard) does not coordinate workers. Horizontal scaling relies on `SKIP LOCKED`.

### Delivery semantics

Publication is at-least-once. A worker can crash after RabbitMQ confirms a message and before PostgreSQL is marked `PUBLISHED`. After the lease expires, another worker republishes the same outbox id as `messageId`. Future payment consumers must treat that id as the idempotency key.

```mermaid
sequenceDiagram
  participant A as Worker A
  participant MQ as RabbitMQ
  participant PG as PostgreSQL
  participant B as Worker B
  A->>PG: Claim event
  A->>MQ: Publish and receive confirm
  A--xPG: Crash before PUBLISHED update
  Note over PG: Lease expires
  B->>PG: Recover and reclaim with a new token
  B->>MQ: Publish the same messageId again
  B->>PG: Mark PUBLISHED
```

Lease expiration cannot completely prevent duplicate external publication. Finite retries also mean a terminal `FAILED` event needs operational replay before eventual delivery can be claimed. The publisher does not provide global FIFO ordering or exactly-once delivery.

`PAYMENT_REQUESTED` maps to routing key `payment.requested` on durable topic exchange `orderflow.events`. The durable quorum queue `orderflow.payment` is bound to that key. Fulfillment events use `fulfillment.digital.requested`, `fulfillment.subscription.requested` and `fulfillment.physical.requested`. Unsupported event types are not published to a default key. Consumers must declare the same quorum queue arguments.

## Payment processing

Payment processing is at-least-once messaging plus idempotent PostgreSQL business effects. PostgreSQL remains the source of truth. The payment consumer runs only in `--worker-payment`, `--worker` and `--all`. Recovery runs only in `--worker-recovery`, `--worker` and `--all`. Backend-only mode (including no-flag default) does not consume payment messages.

The simulated provider hashes the stable payment reference with SHA-256. The same reference always produces the same initial outcome. Timeout references reconcile with a second hash input. The simulator does not execute or persist real financial charges and does not prove exactly-once charging against a real gateway.

```mermaid
sequenceDiagram
  participant MQ as RabbitMQ
  participant Worker as Payment worker
  participant PG as PostgreSQL
  participant Provider as Simulated provider
  MQ->>Worker: PAYMENT_REQUESTED
  Worker->>PG: Check processed_messages
  Worker->>PG: Load payment and order
  Worker->>PG: Atomic claim PENDING to PROCESSING
  Worker->>PG: COMMIT claim
  Worker->>Provider: charge(reference, persisted amount)
  Provider-->>Worker: SUCCEEDED, FAILED or TIMEOUT
  Worker->>PG: Conditional finalize with ownership token
  Worker->>MQ: ACK after durable outcome
```

### Successful payment and fulfillment events

```mermaid
sequenceDiagram
  participant Worker as Payment worker
  participant PG as PostgreSQL
  participant Outbox as Outbox publisher
  participant MQ as RabbitMQ
  Worker->>PG: BEGIN
  Worker->>PG: Payment SUCCEEDED, order PAID, items stay PENDING
  Worker->>PG: PAYMENT_SUCCEEDED
  Worker->>PG: One fulfillment outbox row per order item
  Worker->>PG: processed_messages
  Worker->>PG: COMMIT
  Worker-->>Worker: ACK only after commit
  Outbox->>MQ: Publish fulfillment events
```

The successful payment transition is the atomic gate for initial fulfillment events. Duplicate message ids, or different message ids for the same payment, cannot create a second set of initial fulfillment events.

### Payment state machine

```mermaid
stateDiagram-v2
  [*] --> PENDING
  PENDING --> PROCESSING: atomic charge claim
  PENDING --> CANCELLED: unpaid order cancellation
  PROCESSING --> SUCCEEDED: provider success
  PROCESSING --> FAILED: definitive provider failure
  PROCESSING --> TIMEOUT: ambiguous provider timeout
  TIMEOUT --> PROCESSING: reconciliation claim
  PROCESSING --> PROCESSING: expired lease reclaimed for reconciliation
```

`SUCCEEDED`, `FAILED` and `CANCELLED` are terminal. Timeout keeps the order in `PAYMENT_PROCESSING`. Success moves the order to `PAID` and does not mark it `COMPLETED`. Definitive failure moves the order to `FAILED` and cancels unprocessed `PENDING` items. Cancellation is allowed only while the payment is still `PENDING` with zero attempts. A cancelled payment is never marked `FAILED`.

### Timeout and reconciliation

```mermaid
sequenceDiagram
  participant Worker as Payment worker
  participant PG as PostgreSQL
  participant Recovery as Recovery worker
  participant Provider as Simulated provider
  Worker->>PG: Persist TIMEOUT and nextRetryAt
  Worker->>Worker: ACK RabbitMQ delivery
  Recovery->>PG: Claim due TIMEOUT with SKIP LOCKED
  Recovery->>Provider: getPaymentStatus(original reference)
  alt known outcome
    Recovery->>PG: Finalize SUCCEEDED or FAILED
  else still unknown
    Recovery->>PG: Schedule next reconciliation
  else attempts exhausted
    Recovery->>PG: Keep TIMEOUT, clear retry schedule
  end
```

A timeout is not a payment failure. Reconciliation exhaustion leaves the payment `TIMEOUT` and the order `PAYMENT_PROCESSING` for operational investigation. Automatic reconciliation then stops.

### Crash before database finalization

```mermaid
sequenceDiagram
  participant A as Worker A
  participant Provider as Simulated provider
  participant PG as PostgreSQL
  participant B as Recovery worker
  A->>PG: Claim payment
  A->>Provider: charge
  Provider-->>A: SUCCEEDED
  A--xPG: Crash before finalize
  Note over PG: Lease expires
  B->>PG: Reclaim with a new token
  B->>Provider: getPaymentStatus(same reference)
  B->>PG: Finalize once
```

Lease expiration does not prove that the provider call never happened. Recovery reconciles the original reference instead of blindly charging again. This recovers simulated outcomes. It does not prove real financial charge persistence.

### Crash after commit before ACK

```mermaid
sequenceDiagram
  participant Worker as Payment worker
  participant PG as PostgreSQL
  participant MQ as RabbitMQ
  Worker->>PG: COMMIT terminal payment
  Worker--xMQ: Crash before ACK
  MQ->>Worker: Redeliver same messageId
  Worker->>PG: Terminal payment or processed_messages
  Worker->>MQ: ACK without repeating business effects
```

### RabbitMQ retry and dead-letter routing

```mermaid
flowchart LR
  Events[orderflow.events] -->|payment.requested| Payment[orderflow.payment]
  Payment -->|transient failure| RetryEx[orderflow.retry]
  RetryEx -->|payment.retry| RetryQ[orderflow.payment.retry]
  RetryQ -->|TTL then DLX| Events
  Payment -->|permanent failure| DLX[orderflow.dlx]
  DLX -->|payment.dead| DLQ[orderflow.payment.dlq]
  Events -->|fulfillment.digital.requested| Digital[orderflow.fulfillment.digital]
  Events -->|fulfillment.subscription.requested| Subscription[orderflow.fulfillment.subscription]
  Events -->|fulfillment.physical.requested| Physical[orderflow.fulfillment.physical]
```

The existing payment queue keeps its original quorum declaration. Retry and dead-letter queues are quorum queues. The retry queue uses a configurable TTL, default 10 seconds, then dead-letters back to `orderflow.events` with routing key `payment.requested`. Because quorum TTL plus dead-lettering is not treated as a silent durability guarantee, the retry queue is declared with `x-dead-letter-strategy=at-least-once` and `x-overflow=reject-publish`. Retry publication waits for a confirm and a successful route before the original delivery is acknowledged. Exhausted transport retries go to the DLQ. Definitive business payment failures are committed and acknowledged; they are not dead-lettered.

Changing `PAYMENT_RETRY_DELAY_MS` after the retry queue exists requires an operational queue argument update. Recreating the existing payment queue is not done.

There is no automatic DLQ replay. An operator can inspect `orderflow.payment.dlq` and republish a corrected original payload to `orderflow.events` with routing key `payment.requested`, preserving `messageId` and `correlationId`. Replay is unsafe if the payment is already terminal unless the consumer's idempotency checks are left intact. Digital poison messages go to `orderflow.fulfillment.digital.dlq` and can be inspected the same way. Do not purge development queues to replay them.

### Atomic claiming and finalization

Charge claiming uses a conditional update for a known payment id. `SKIP LOCKED` is reserved for recovery batches.

```sql
UPDATE payments
SET
  status = 'PROCESSING',
  attempts = attempts + 1,
  processing_token = gen_random_uuid(),
  processing_expires_at = NOW() + ($2 * INTERVAL '1 millisecond'),
  next_retry_at = NULL,
  updated_at = NOW()
WHERE id = $1
  AND status = 'PENDING'
  AND attempts < $3
RETURNING *;
```

The claim transaction locks the order, then the payment, then moves a `PENDING` order to `PAYMENT_PROCESSING` and appends `PAYMENT_STARTED`. The provider is called only after that transaction commits. Recovery claims use the same parent-order-first lock order. A cancelled order or cancelled payment is treated as a terminal no-op: the worker records the message and acknowledges it without charging.

```sql
UPDATE payments
SET
  status = 'SUCCEEDED',
  paid_at = NOW(),
  processing_token = NULL,
  processing_expires_at = NULL,
  next_retry_at = NULL,
  failure_reason = NULL,
  updated_at = NOW()
WHERE id = $1
  AND status = 'PROCESSING'
  AND processing_token = $2
  AND processing_expires_at > NOW();
```

If that update affects zero rows, the worker does not overwrite another owner's state and does not create fulfillment events.

Recovery first lists due `PROCESSING` and `TIMEOUT` payments, then claims each candidate in its own transaction. Each claim locks the parent order, then the payment, matching charge claiming and cancellation. Cancelled orders and cancelled payments are skipped.

```sql
SELECT payment.id, payment.order_id
FROM payments AS payment
INNER JOIN orders AS parent ON parent.id = payment.order_id
WHERE parent.status <> 'CANCELLED'
  AND payment.status <> 'CANCELLED'
  AND (
    (payment.status = 'PROCESSING' AND payment.processing_expires_at <= NOW())
    OR (
      payment.status = 'TIMEOUT'
      AND payment.next_retry_at IS NOT NULL
      AND payment.next_retry_at <= NOW()
      AND payment.reconciliation_attempts < $1
    )
  )
ORDER BY COALESCE(payment.processing_expires_at, payment.next_retry_at) ASC, payment.id ASC
LIMIT $2;
```

```sql
SELECT id, status FROM orders WHERE id = $orderId FOR UPDATE;
SELECT id, status FROM payments WHERE id = $paymentId FOR UPDATE;

UPDATE payments
SET
  status = 'PROCESSING',
  processing_token = gen_random_uuid(),
  processing_expires_at = NOW() + ($leaseMs * INTERVAL '1 millisecond'),
  next_retry_at = NULL,
  reconciliation_attempts = reconciliation_attempts + 1,
  updated_at = NOW()
WHERE id = $paymentId
  AND (
    (status = 'PROCESSING' AND processing_expires_at <= NOW())
    OR (
      status = 'TIMEOUT'
      AND next_retry_at IS NOT NULL
      AND next_retry_at <= NOW()
      AND reconciliation_attempts < $maxAttempts
    )
  )
RETURNING *;
```

Recovery does not reset valid leases and does not move expired `PROCESSING` payments back to `PENDING`.

Message deduplication uses:

```sql
UNIQUE (consumer_name, message_id)
```

The stable consumer name is `payment-consumer`. A processed-message lookup is an optimization. The unique constraint and payment state machine enforce correctness. Timeout persistence does not insert a terminal processed-message row, because PostgreSQL recovery still owns the remaining work.

A short Redis lock keyed by payment id reduces contention. Redis is optional. If Redis is unavailable, PostgreSQL claiming still serializes ownership. The existing Redis lock adapter prefixes keys with `lock:`.

If a payment request is no longer available on RabbitMQ, recovery also claims stale `PENDING` payments older than the processing lease and charges them through the same claim path. This keeps unresolved payments from being stranded after a lost delivery.

### Horizontal scaling and shutdown

Several payment consumers and recovery workers can run together. Active ownership is exclusive because of the conditional claim, ownership token and lease. On shutdown the consumer stops new work, cancels the RabbitMQ consumer, waits for in-flight handlers up to `PAYMENT_SHUTDOWN_TIMEOUT_MS`, and leaves unfinished deliveries eligible for redelivery. Unfinished PostgreSQL claims remain recoverable after lease expiration.

Payment attempts, committed outcomes, duration, reconciliation results, active jobs, retries and expired leases are recorded in application metrics and structured Pino logs; OpenTelemetry spans cover the payment and outbox paths. Dashboard revenue continues to use successful payments with `paidAt`. The dashboard overview cache keeps its bounded 60 to 180 second TTL and is not invalidated on payment commit, so revenue can lag by that TTL.

The message envelope is versioned. `messageId` is the outbox row id and stays stable across retries. `correlationId` is the order id. `occurredAt` is the original outbox creation time. Existing payload fields are preserved.

RabbitMQ publishing uses a dedicated confirm channel, `mandatory: true`, bounded confirm and drain waits, and treats `channel.publish() === false` as backpressure rather than success. A mandatory return fails the publication even if a confirm later arrives.

## Order status lifecycle

```mermaid
stateDiagram-v2
  [*] --> PENDING: idempotent order transaction
  PENDING --> PAYMENT_PROCESSING: payment claim commits
  PENDING --> CANCELLED: unpaid cancel endpoint
  PAYMENT_PROCESSING --> PAID: payment SUCCEEDED
  PAYMENT_PROCESSING --> FAILED: definitive payment failure
  PAYMENT_PROCESSING --> PAYMENT_PROCESSING: timeout or lease recovery
  PAID --> PROCESSING: first fulfillment starts
  PROCESSING --> COMPLETED: all items COMPLETED
  PROCESSING --> PARTIALLY_FAILED: terminal items mixed, at least one COMPLETED
  PROCESSING --> FAILED: terminal items with none COMPLETED
  FAILED --> PROCESSING: manual retry accepted for eligible paid items
  PARTIALLY_FAILED --> PROCESSING: manual retry accepted for remaining eligible items
```

`COMPLETED`, `PARTIALLY_FAILED`, `FAILED` and `CANCELLED` are terminal for automatic processing. Only explicit manual retry on a paid order with eligible failed items reopens `FAILED` or `PARTIALLY_FAILED` to `PROCESSING`. A payment timeout leaves the payment `TIMEOUT` and the order `PAYMENT_PROCESSING` until reconciliation or operator investigation; it is not treated as a failed order. Payment failure cancels all still-`PENDING` items and retains completed effects when they exist. Parent-order transitions are appended to `order_events` only when the status actually changes, and finalization locks the parent order so concurrent item completions aggregate committed sibling state.

`OrderFinalizationService` computes the status from locked item counts: no fulfillment started and all items pending stays `PAID`; any non-terminal item after fulfillment started is `PROCESSING`; all completed is `COMPLETED`; terminal mixed completed and failed/cancelled is `PARTIALLY_FAILED`; terminal with no completed items is `FAILED`. Empty orders are not completed. Fulfillment artifacts are retained on partial failure; the MVP does not refund or compensate completed items.

## Availability and shutdown

Processes start even when a dependency is down and keep reconnecting in the background. Liveness stays green while readiness reports the outage. This also lets application containers start before the infrastructure, which runs in a separate Compose project.

On `SIGINT` or `SIGTERM`, the outbox publisher, payment recovery and fulfillment recovery stop scheduling and claiming, then wait for in-flight work. Payment and digital consumers cancel RabbitMQ consumption, wait up to the configured shutdown timeout for in-flight handlers, and leave unfinished deliveries eligible for redelivery. Unfinished fulfillment claims remain recoverable after lease expiration. The HTTP server closes after that, and the database, Redis and RabbitMQ connections close last.

## Database

PostgreSQL is the source of truth. Inject `PrismaService` directly. The schema lives in `backend/src/database/schema.prisma`; 14 committed SQL migrations live in `backend/src/database/migrations`, with Prisma's `_prisma_migrations` table tracking applied history. The generated Prisma client is not committed. Every application table is in the shared `orderflow` database; general development, E2E configuration and the current k6 suite all target that database and Redis DB `0`.

### Entity-relationship model

```mermaid
erDiagram
  Customer ||--o{ Order : places
  Customer ||--o{ DigitalEntitlement : owns
  Customer ||--o{ Subscription : holds
  Product ||--o{ OrderItem : "snapshotted in"
  Product ||--o| Inventory : "has stock"
  Product ||--o{ DigitalEntitlement : grants
  Product ||--o{ Subscription : defines
  Order ||--|| Payment : "has one"
  Order ||--o{ OrderItem : contains
  Order ||--o{ OrderEvent : records
  OrderItem ||--o| Shipment : "may create"
  OrderItem ||--o| InventoryReservation : "may reserve"
  OrderItem ||--o| DigitalEntitlement : "may grant"
  OrderItem ||--o| SubscriptionActivation : "may activate"
  Subscription ||--o{ SubscriptionActivation : histories
  Inventory ||--o{ InventoryReservation : tracks

  Customer {
    uuid id PK
    string firstName
    string lastName
    string phone UK "nullable, unique"
    string passwordHash "nullable Argon2id"
  }
  Product {
    uuid id PK
    enum type "DIGITAL|SUBSCRIPTION|PHYSICAL"
    bigint price "whole Toman"
    int subscriptionDurationDays "required for SUBSCRIPTION"
    enum status "ACTIVE|INACTIVE"
  }
  Order {
    uuid id PK
    uuid customerId FK
    enum status
    bigint totalAmount
    string idempotencyKey "unique per customer"
    string requestHash "SHA-256"
  }
  Payment {
    uuid id PK
    uuid orderId FK "unique"
    bigint amount
    enum status
    string reference UK
    int attempts
    int reconciliationAttempts
    uuid processingToken "lease owner"
    timestamptz processingExpiresAt
    timestamptz nextRetryAt
  }
  OrderItem {
    uuid id PK
    uuid orderId FK
    uuid productId FK
    enum productType
    int quantity
    bigint unitPrice
    bigint totalAmount
    int subscriptionDurationDays "snapshot"
    enum status
    int attempts
    int maxAttempts
    uuid processingToken
    timestamptz processingExpiresAt
  }
  OrderEvent {
    uuid id PK
    uuid orderId FK
    uuid orderItemId FK "optional, composite with orderId"
    enum eventType
    string previousStatus
    string newStatus
    jsonb metadata
  }
  Shipment {
    uuid id PK
    uuid orderItemId FK "unique"
    string trackingCode UK
    enum status
  }
  Inventory {
    uuid id PK
    uuid productId FK "unique"
    int availableQuantity
    int reservedQuantity
  }
  InventoryReservation {
    uuid id PK
    uuid inventoryId FK
    uuid orderItemId FK "unique"
    int quantity
    enum status
  }
  DigitalEntitlement {
    uuid id PK
    uuid customerId FK
    uuid productId FK
    uuid orderItemId FK "unique"
    enum status
  }
  Subscription {
    uuid id PK
    uuid customerId FK
    uuid productId FK
    enum status
    timestamptz startsAt
    timestamptz expiresAt
  }
  SubscriptionActivation {
    uuid id PK
    uuid subscriptionId FK
    uuid orderItemId FK "unique"
    int durationDays
    timestamptz previousExpiresAt
    timestamptz newExpiresAt
  }
  ProcessedMessage {
    uuid id PK
    string consumerName "unique with messageId"
    string messageId
  }
  OutboxEvent {
    uuid id PK
    uuid eventId UK
    string eventType
    string aggregateType
    uuid aggregateId
    jsonb payload
    enum status "PENDING|PROCESSING|PUBLISHED|FAILED"
    int attempts
    uuid processingToken
    timestamptz processingExpiresAt
    timestamptz nextRetryAt
  }
```

`ProcessedMessage` and `OutboxEvent` have no foreign keys to business tables: outbox rows store aggregate type/id and payload so shared infrastructure never depends on business modules; processed messages are keyed by `(consumer_name, message_id)`.

### Ownership boundaries and relationships

- **Customers and catalog.** `customers` holds Argon2id password hashes; legacy seeded customers may have null hashes. `products` is the catalog with server-owned price, type, optional duration and optional JSONB metadata. `inventories` is one-to-one with a physical product and holds `available_quantity` and `reserved_quantity`.
- **Order aggregate.** `orders`, `order_items`, `payments` and `order_events` are owned by the orders/payment flows. An order has exactly one payment (`payments.order_id` unique) and one or more items. Product name/type/price/duration are snapshotted into order items at creation, so later catalog edits do not change a placed order. `order_events` is append-only history; an item-level event uses a composite foreign key `(order_item_id, order_id) -> order_items(id, order_id)` so it cannot reference an item from a different order.
- **Fulfillment records.** `shipments`, `inventory_reservations`, `digital_entitlements` and `subscription_activations` each have a unique `order_item_id`, enforcing at most one result per item. `subscriptions` is unique per `(customer_id, product_id)` and stores current validity; `subscription_activations` is immutable per purchased item and records duration plus previous/new expiration. `inventory_reservations` links one item to an inventory row and its reservation status.
- **Messaging state.** `outbox_events` holds pending/sent events and leases; `processed_messages` deduplicates terminal RabbitMQ deliveries per consumer.

### State, constraints and indexes

- **Money.** All monetary columns are PostgreSQL `BIGINT` whole Toman values. API input/output uses non-negative integer strings and no floating-point arithmetic. CHECK constraints keep prices, totals and payment amounts non-negative; `order_items` also checks `total_amount = unit_price * quantity` and positive quantities, and subscription rows check `expires_at > starts_at`.
- **Idempotent creation.** `orders` has `UNIQUE (customer_id, idempotency_key)` plus `request_hash`. Its `(created_at)`, `(customer_id, created_at)` and `(status, created_at)` indexes support list and filter queries.
- **Payment correctness.** `payments` has unique `order_id` and `reference`. CHECK constraints enforce non-negative attempts, the processing-ownership/lease shape, `SUCCEEDED` requiring `paid_at`, terminal statuses clearing retry state, retries only for `TIMEOUT`, and `CANCELLED` never having `paid_at`. Indexes cover dashboard `(status, paid_at)`, stale recovery `(status, processing_expires_at)` and `(status, next_retry_at)`, plus `(status, created_at)` and `(created_at, id)`.
- **Item processing and integrity.** `order_items` has `UNIQUE (id, order_id)` for the composite event FK and indexes on `(order_id, status)`, `(product_id)`, `(status, next_retry_at)`, `(status, processing_expires_at)` and `(status, updated_at)`. CHECK constraints enforce `attempts <= max_attempts`, positive `max_attempts`, processing ownership fields, completed timestamps, retry schedules and terminal rows not retaining retry state. Unique child constraints prevent duplicate entitlement, activation, reservation or shipment for an item.
- **Inventory safety.** `inventories.product_id` is unique. Non-negative CHECK constraints guard `available_quantity` and `reserved_quantity`; reservation quantity must be positive. Conditional SQL updates (`available_quantity >= quantity`, `reserved_quantity >= quantity`) are the concurrency gate, and `inventory_reservations` has an index on `(inventory_id, status)`.
- **Subscriptions.** `UNIQUE (customer_id, product_id)` makes concurrent first purchases safe with `INSERT ... ON CONFLICT DO NOTHING`. Indexes support effective-status listing `(status, expires_at)`, customer filtering and activation history.
- **Deduplication and recovery.** `processed_messages` has `UNIQUE (consumer_name, message_id)` and a `processed_at` index. `outbox_events` has unique `event_id` and indexes on `(status, next_retry_at)`, `(status, processing_expires_at)` and `(aggregate_id, event_type, status)` for claiming, recovery and pending-recovery checks.
- **Referential policy.** Business foreign keys use `RESTRICT`/`NO ACTION` to prevent deleting referenced history. Migrations evolve the schema incrementally and preserve existing data; seed operations are idempotent and never reset inventory counters.

The runtime image includes the Prisma CLI, so migrations can be applied with:

```bash
docker compose --env-file .env -f deploy/apps/docker-compose.yml run --rm --entrypoint node_modules/.bin/prisma backend migrate deploy
```

## Redis, locking, caching and rate limiting

`RedisService` wraps one ioredis connection (DB `0` by default, lazy connect, 5 s connect/command timeouts, no offline queue, capped reconnect backoff). It exposes the shared `client`, `createLock()` through `redlock-universal` with an `IoredisAdapter` key prefix `lock:`, and `consumeRateLimit()` through an atomic Lua `INCR` + `PEXPIRE` fixed-window script keyed `ratelimit:<key>`. Redis runs with AOF enabled and `noeviction`. Command failures fail fast and are recorded in metrics and logs.

**Distributed locks are an optimisation, not a correctness authority.** Lock TTL is validated to be 1–60 seconds; payment and fulfillment locks use `PAYMENT_LOCK_TTL_MS`/`FULFILLMENT_LOCK_TTL_MS` (default 15 seconds), dashboard cache generation uses 20 seconds, and consumers pass `retryAttempts: 0`. The logical lock keys are `orderflow:lock:payment:<paymentId>` and `orderflow:lock:fulfillment:<orderItemId>`, and the shared `IoredisAdapter` applies the `lock:` key prefix, so one process does not concurrently work the same aggregate. If Redis is down or the lock is already held, the worker logs a fallback and continues; PostgreSQL conditional claims, ownership tokens, leases, unique constraints and row locks are what guarantee single ownership and idempotency. No multi-node Redlock quorum is configured; the single Redis instance is a contention reducer.

**Caching.** The dashboard overview is cached under `orderflow:dashboard:overview:v1:<rangeHash>` with a random TTL of 60–180 seconds. Dashboard cache reads/writes and lock acquire/release use a 400 ms timeout wrapper; cache misses use a 20-second lock to reduce stampede and wait briefly for another generator, then fall back to a PostgreSQL `REPEATABLE READ` aggregation with a 15-second timeout. A cache or lock failure falls back to PostgreSQL and never makes the dashboard unavailable. Revenue can lag by the cache TTL because payment commits do not invalidate it.

**Rate limiting.** Fixed-window limits protect order creation (`ORDER_CREATE_RATE_LIMIT`, default 30 per 60 seconds), auth endpoints (`AUTH_LOGIN_RATE_LIMIT`, `AUTH_SIGNUP_RATE_LIMIT`, shared window) and seed generation. Order-creation limiter failures fail open because PostgreSQL idempotency and constraints protect correctness; authentication rate-limit failures fail closed with HTTP 503. Rate limiting is never used as an idempotency mechanism.

Redis also holds password-reset OTPs (`auth:otp:*`, hashed, 120-second TTL) and JWT token versions (`auth:tokenver:<customerId>`, 8-day expiry). Those auth features depend on Redis availability, while order, payment, fulfillment and inventory correctness remain in PostgreSQL.

## RabbitMQ

`RabbitmqService` owns one connection per process (vhost `/`) and reconnects with capped exponential backoff (0.5s to 30s, with jitter). On every connection and reconnection it marks the connection ready, then runs publisher setup before consumer setup. The topology is declared idempotently with three durable exchanges and 12 durable quorum queues:

```mermaid
flowchart LR
  Outbox[Outbox publisher] -->|persistent JSON + confirm| Events[orderflow.events<br/>topic]
  Events -->|payment.requested| Pay[orderflow.payment]
  Events -->|fulfillment.digital.requested| Dig[orderflow.fulfillment.digital]
  Events -->|fulfillment.subscription.requested| Sub[orderflow.fulfillment.subscription]
  Events -->|fulfillment.physical.requested| Phy[orderflow.fulfillment.physical]
  Pay -->|transient retry| Retry[orderflow.retry<br/>direct]
  Dig -->|transient retry| Retry
  Sub -->|transient retry| Retry
  Phy -->|transient retry| Retry
  Retry -->|*.retry| RQ[orderflow.payment.retry<br/>orderflow.fulfillment.*.retry]
  RQ -->|TTL then dead-letter| Events
  Pay -->|permanent failure| DLX[orderflow.dlx<br/>direct]
  Dig -->|permanent failure| DLX
  Sub -->|permanent failure| DLX
  Phy -->|permanent failure| DLX
  DLX -->|*.dead| DLQ[orderflow.payment.dlq<br/>orderflow.fulfillment.*.dlq]
```

- **Exchanges.** `orderflow.events` is a durable topic exchange bound to each main queue by its routing key (`payment.requested`, `fulfillment.digital.requested`, `fulfillment.subscription.requested`, `fulfillment.physical.requested`). `orderflow.retry` is a durable direct exchange for `payment.retry` and `fulfillment.<type>.retry`. `orderflow.dlx` is a durable direct exchange for `payment.dead` and `fulfillment.<type>.dead`.
- **Queues.** `orderflow.payment`, `orderflow.fulfillment.digital`, `orderflow.fulfillment.subscription` and `orderflow.fulfillment.physical` are durable quorum queues. Each has a matching `.retry` quorum queue with `x-message-ttl` (`PAYMENT_RETRY_DELAY_MS`/`FULFILLMENT_TRANSPORT_RETRY_DELAY_MS`, default 10 s), `x-dead-letter-exchange=orderflow.events`, its original routing key, `x-dead-letter-strategy=at-least-once` and `x-overflow=reject-publish`. Each also has a matching `.dlq` quorum queue. No other application queues exist.
- **Envelope and lifecycle.** The outbox publisher sends persistent JSON over a dedicated confirm channel with `mandatory: true`, confirm and drain waits, and a bounded timeout; it resolves only after the broker confirms and the message was routable. The envelope contains `messageId` (the stable outbox row id), `correlationId` (the order id), `occurredAt`, event type/version and payload, with W3C trace headers. Consumers declare the same topology, use manual acknowledgement on the delivering channel and opaque-payload validation. Successful or idempotent duplicate handling acknowledges only after durable PostgreSQL state is committed. Transient failures publish to `orderflow.retry` (incrementing `x-orderflow-retry-count`) and acknowledge the original only after the retry publish is confirmed; the retry queue's TTL dead-letters back to `orderflow.events`. Permanent/invalid messages, or exhausted retries (`PAYMENT_RETRY_MAX_ATTEMPTS` or `FULFILLMENT_TRANSPORT_MAX_RETRIES`, default 5), go to `orderflow.dlx` with failure metadata headers and are acknowledged only after that publish is confirmed. If a retry or dead-letter transfer publication fails, the original delivery is not acknowledged: the consumer waits the existing transport retry delay, then requeues it to avoid a hot loop. There is no automatic DLQ replay; DLQs are inspected/operated manually, and DLQ messages are not purged as part of normal processing.
- **Connection and consumer mechanics.** `RabbitmqConsumerHost.register()` runs in a constructor or `onModuleInit`. Each consumer gets its own channel and prefetch; reconnect replaces the previous consumer instead of registering a second one. Consumers start only after the confirm publisher is ready. A thrown handler error becomes an explicit retry rather than an infinite nack/requeue loop. RabbitMQ at-least-once delivery can duplicate messages; `processed_messages`, business state, ownership tokens and unique constraints provide idempotency. Changing a retry queue's TTL arguments after creation requires an operational queue update; the existing payment queue keeps its original quorum declaration and is not recreated automatically.

## Observability

Observability is optional for correctness but is part of the runtime design: structured logs, health checks, Prometheus application metrics, OpenTelemetry traces and four Grafana dashboards are implemented. Monitoring is a separate Compose project and does not need to run for the API or workers to function.

- **Logs.** Pino writes structured logs; `NODE_ENV=development` uses `pino-pretty` colored single lines, otherwise JSON. Request logs omit headers and query strings. Order, payment, fulfillment, outbox and recovery logs carry IDs and outcomes; active spans add `trace_id` and `span_id`. Simulated password-reset OTPs are intentionally logged for local review. NestJS Observe telemetry is optional and enabled only when `OBSERVE_APP_KEY` and `OBSERVE_APP_SECRET` are set.
- **Health.** `GET /api/v1/health/live` reports process liveness without external calls. `GET /api/v1/health/ready` checks PostgreSQL, Redis and RabbitMQ and returns HTTP 503 with the failing checks when a dependency is unavailable; `GET /api/v1/health` adds uptime and timestamp. Processes start while dependencies are down and reconnect in the background.
- **Application metrics.** Each process owns one `prom-client` registry with default process metrics plus bounded-label families for HTTP requests/duration/in-flight, orders and status transitions, idempotency outcomes, payment attempts/outcomes/reconciliation/active jobs, fulfillment attempts/outcomes/duration/active jobs, recovery runs/items/retries/expired leases, RabbitMQ deliveries/dispositions/duplicates/publications/connection, outbox claims/publications/lag/gauges/active jobs, Redis operations/connection, cache lookups, distributed lock attempts/duration and PostgreSQL pool gauges. IDs, emails, phone numbers, raw URLs and error messages are not labels. Recording failures are logged and never change business results.

Each process serves `GET /metrics` on a dedicated lightweight HTTP listener, not on the business API port. `METRICS_HOST` defaults to `127.0.0.1` in code; `.env.example` and local `.env` set `0.0.0.0` so the containerised Prometheus can reach host processes through `host.docker.internal`. `METRICS_ENABLED=false` disables the listener and recording. Docker Compose sets `METRICS_HOST=0.0.0.0` and `METRICS_PORT=9100` per container; worker ports are not published.

When `METRICS_PORT` is unset (the local default), the listener binds an ephemeral port with `listen(0)`. After binding it atomically writes one Prometheus file-SD JSON target under `deploy/monitoring/prometheus/targets/` containing `execution_mode`, `service_name`, `process`, a unique `instance` and PID metadata. Startup removes only files whose recorded PID is no longer alive; graceful shutdown removes its own file. Prometheus reloads the file-SD directory every 5 seconds, so local processes attach and detach without fixed ports or a Prometheus restart. Setting `METRICS_PORT` explicitly gives a stable local port. The historical fixed local port table and `prometheus.local-physical.yml` overlay in the Phase 2 report are superseded by this dynamic file-SD behavior.

Outbox database gauges are refreshed by a snapshot collector only in processes running the outbox worker (`--all`, `--worker` or `--worker-outbox`). With several collectors, aggregate with `max by (status) (orderflow_outbox_events)`. A failed snapshot sets `orderflow_metrics_snapshot_success` to `0` and keeps the last successful values.

- **Distributed tracing.** `src/infrastructure/observe/tracing` starts one OpenTelemetry SDK before NestJS loads instrumented libraries, exporting OTLP HTTP traces to the OpenTelemetry Collector (HTTP `4318`, local or `otel-collector:4318` in Docker), which forwards them to Jaeger (`16686` in this stack). Applications do not send traces directly to Jaeger. Service names distinguish `orderflow-api`, `orderflow-all` and `orderflow-worker-<role>`. HTTP server spans use normalized routes; incoming W3C `traceparent` is honored; health and `/metrics` are excluded. The existing outbox JSON payload stores `traceContext` and strips it before RabbitMQ publication; messages carry `traceparent`/`tracestate` headers. PostgreSQL spans record the SQL verb only, Redis spans the command name only. Passwords, OTPs, JWTs, authorization headers, cookies, request bodies, phone numbers and emails are not exported as span attributes. `TRACING_ENABLED=false` disables it. Tracing is best-effort: Collector/Jaeger downtime never fails readiness or business transactions, and Jaeger uses in-memory storage.
- **Prometheus and Grafana.** `deploy/monitoring/docker-compose.yml` runs Prometheus (`9090`), Grafana (`3002`), the Collector and Jaeger on the shared external `orderflow-network`; `monitoring:up` creates the network if needed. Prometheus scrapes itself, RabbitMQ `rabbitmq:15692` and `/metrics/per-object`, plus OrderFlow. `MONITORING_MODE=local` selects `deploy/monitoring/prometheus/prometheus.yml`, whose `orderflow-local` job uses `file_sd_configs` over `targets/*.json`; `MONITORING_MODE=docker` (the Compose fallback when unset) selects `prometheus.docker.yml`, which statically scrapes `backend:9100` and each `worker-*:9100` Compose service. Change mode requires a Prometheus restart/reload; do not scrape both topologies at once. Local `.env.example` sets `MONITORING_MODE=local`. Grafana provisions four dashboards (`orderflow-api-overview`, `orderflow-rabbitmq-workers`, `orderflow-business-operations`, `orderflow-system-resources`) and uses bounded labels/filters (`$job`, `$route`) rather than hard-coded local instances. These dashboards are operational signals, not a financial ledger; PostgreSQL remains the source of truth. Historical measurements and the current file-SD change are described in the dated monitoring reports.

## Digital fulfillment

Digital fulfillment is at-least-once messaging plus idempotent PostgreSQL business effects. RabbitMQ does not provide exactly-once delivery. A crash after commit and before ACK is safe because redelivery finds the entitlement, completed item and `processed_messages` row.

`FulfillmentModule` owns shared claiming, ownership, retry scheduling, recovery and message validation. `DigitalModule` owns entitlement creation and the digital consumer. `SubscriptionsModule` owns subscription activation and the subscription consumer. `PhysicalModule` owns inventory reservation, shipment creation and the physical consumer. `OrdersModule` owns aggregate order finalization. Dependency direction is Digital/Subscriptions/Physical → Fulfillment → Orders. Fulfillment does not import Digital, Subscriptions or Physical.

```mermaid
flowchart LR
  DigitalWorker[Digital worker] --> Fulfillment[FulfillmentService]
  DigitalWorker --> Digital[DigitalService]
  SubscriptionWorker[Subscription worker] --> Fulfillment
  SubscriptionWorker --> Subscriptions[SubscriptionsService]
  Recovery[Fulfillment recovery] --> Fulfillment
  Fulfillment --> Orders[OrderFinalizationService]
  Fulfillment --> Outbox[OutboxService]
  Digital --> PG[(PostgreSQL)]
  Subscriptions --> PG
  Fulfillment --> PG
  Orders --> PG
```

The digital consumer runs only in `--worker-digital`, `--worker` and `--all`. Recovery runs only in `--worker-recovery`, `--worker` and `--all`. Backend-only mode (including no-flag default) does not consume fulfillment messages.

### Digital fulfillment sequence

```mermaid
sequenceDiagram
  participant MQ as RabbitMQ
  participant Worker as Digital worker
  participant PG as PostgreSQL
  MQ->>Worker: DIGITAL_FULFILLMENT_REQUESTED
  Worker->>PG: Check processed_messages
  Worker->>PG: Load order, payment and item
  Worker->>PG: Atomic claim PENDING to PROCESSING
  Worker->>PG: COMMIT claim
  Worker->>PG: BEGIN lock Order, Payment, Order Item
  Worker->>PG: Validate processing token and lease
  Worker->>PG: Insert entitlement, complete item, events, finalize, processed_messages
  Worker->>PG: COMMIT
  Worker->>MQ: ACK
```

Customer and product identities come from PostgreSQL. Message payload prices, quantities and product types are ignored. DIGITAL quantity must be 1. An existing entitlement is accepted only when customer, product and order item match.

### Order item state machine

```mermaid
stateDiagram-v2
  [*] --> PENDING
  PENDING --> PROCESSING: atomic claim
  PROCESSING --> COMPLETED: entitlement and ownership match
  PROCESSING --> RETRY_PENDING: retryable failure with attempts remaining
  PROCESSING --> FAILED: permanent failure or attempts exhausted
  RETRY_PENDING --> PENDING: recovery dispatch creates a new outbox event
  PROCESSING --> RETRY_PENDING: expired lease with attempts remaining
  PROCESSING --> FAILED: expired lease after maximum attempts
  PENDING --> CANCELLED: unpaid order cancellation or definitive payment failure
  FAILED --> PENDING: manual retry of an eligible paid item
```

`COMPLETED`, `FAILED` and `CANCELLED` are terminal for automatic processing. Duplicate messages do not restart failed or cancelled items.

A consumer that finds an item already `PROCESSING` acknowledges the RabbitMQ delivery. That is safe when the recovery worker is running: PostgreSQL still owns the processing token and lease, and recovery reclaims expired leases or due retries. Split deployments must start `--worker-recovery`. Infinite nack/requeue is not used for this case.

Paid `PENDING` items older than `FULFILLMENT_PENDING_RECOVERY_GRACE_MS` can be recovered by inserting a replacement outbox event with the current `expectedAttempts`. Recovery skips items that still have an unpublished `PENDING` or `PROCESSING` fulfillment outbox row. After `FULFILLMENT_PENDING_RECOVERY_MAX_OUTBOX_EVENTS` fulfillment-requested rows, recovery marks the item `FAILED` with reason `pending fulfillment recovery exhausted` and does not reset attempts.

If recovery finds an expired digital `PROCESSING` item whose entitlement already matches the customer, product and item, it completes the item. If the entitlement identity does not match, the item is failed with `INCONSISTENT_ENTITLEMENT` for investigation. Duplicate access is not granted.

### Atomic claiming, completion and locking

Claiming locks Order → Payment → Order Item, then uses a conditional update. `SKIP LOCKED` is not used for a known item.

```sql
UPDATE order_items
SET
  status = 'PROCESSING',
  attempts = attempts + 1,
  processing_token = gen_random_uuid(),
  processing_expires_at = NOW() + ($leaseMs * INTERVAL '1 millisecond'),
  next_retry_at = NULL,
  updated_at = NOW()
WHERE id = $orderItemId
  AND order_id = $orderId
  AND product_type = 'DIGITAL'
  AND status = 'PENDING'
  AND attempts < max_attempts
RETURNING *;
```

Completion is ownership-sensitive:

```sql
UPDATE order_items
SET
  status = 'COMPLETED',
  completed_at = NOW(),
  processing_token = NULL,
  processing_expires_at = NULL,
  next_retry_at = NULL,
  failure_reason = NULL,
  updated_at = NOW()
WHERE id = $orderItemId
  AND status = 'PROCESSING'
  AND processing_token = $processingToken
  AND processing_expires_at > NOW();
```

If that update affects zero rows, the transaction rolls back, including any entitlement insert.

### Concurrent order finalization

```mermaid
sequenceDiagram
  participant A as Worker A
  participant B as Worker B
  participant PG as PostgreSQL
  A->>PG: SELECT order FOR UPDATE
  B->>PG: wait for the same order lock
  A->>PG: complete item A, aggregate statuses, maybe ORDER_COMPLETED
  A->>PG: COMMIT
  B->>PG: acquire lock, complete item B, aggregate committed sibling states
  B->>PG: COMMIT
```

Finalization uses READ COMMITTED and parent-order locking so aggregation sees previously committed sibling updates. Terminal order events are appended only on an actual status transition. Payment status is not changed.

```sql
SELECT id, status
FROM orders
WHERE id = $orderId
FOR UPDATE;

SELECT status, COUNT(*)
FROM order_items
WHERE order_id = $orderId
GROUP BY status;
```

Paid-order rules: all `PENDING` and fulfillment not started stays `PAID`; any non-terminal item after start is `PROCESSING`; all `COMPLETED` is `COMPLETED`; mixed terminal completed and failed/cancelled is `PARTIALLY_FAILED`; terminal with no completed items is `FAILED`. Empty orders are not completed. A `PROCESSING` order does not regress to `PAID`.

### Business retry and recovery

Business retries are stored in PostgreSQL. Attempts increment only on claim. Retry delay is exponential with jitter and capped by `FULFILLMENT_RETRY_MAX_DELAY_MS`. Recovery lists DIGITAL and SUBSCRIPTION items. PHYSICAL items are recovered only when `PHYSICAL_RECOVERY_ENABLED=true`.

```sql
SELECT order_id, id, product_type
FROM order_items
WHERE product_type IN ('DIGITAL', 'SUBSCRIPTION')
  AND (
    (status = 'PROCESSING' AND processing_expires_at <= NOW())
    OR (status = 'RETRY_PENDING' AND next_retry_at <= NOW())
  );
```

Each recovery transaction locks the parent order first, then the item, and revalidates. Due retries move the item to `PENDING` and insert a new fulfillment outbox row in the same transaction. DIGITAL retries emit `DIGITAL_FULFILLMENT_REQUESTED`. SUBSCRIPTION retries emit `SUBSCRIPTION_FULFILLMENT_REQUESTED`. The new business attempt gets a new outbox identity and `expectedAttempts` equal to the persisted item attempts. A delayed original message without that generation, or with `expectedAttempts = 0`, cannot claim a later PENDING generation.

```sql
UPDATE order_items
SET status = 'PENDING', next_retry_at = NULL, updated_at = NOW()
WHERE id = $orderItemId
  AND status = 'RETRY_PENDING'
  AND next_retry_at <= NOW()
  AND attempts < max_attempts;
```

Transport retries use `orderflow.fulfillment.digital.retry` and preserve the original `messageId`. Exhausted transport retries go to `orderflow.fulfillment.digital.dlq`. Terminal business failures are committed and acknowledged.

### Crash before commit

```mermaid
sequenceDiagram
  participant Worker as Digital worker
  participant PG as PostgreSQL
  participant Recovery as Recovery worker
  Worker->>PG: Claim item
  Worker--xPG: Crash before fulfillment commit
  Note over PG: Item remains PROCESSING until the lease expires
  Recovery->>PG: Invalidate ownership and schedule retry or fail
```

### Crash after commit before ACK

```mermaid
sequenceDiagram
  participant Worker as Digital worker
  participant PG as PostgreSQL
  participant MQ as RabbitMQ
  Worker->>PG: COMMIT entitlement, item COMPLETED, processed_messages
  Worker--xMQ: Crash before ACK
  MQ->>Worker: Redeliver same messageId
  Worker->>PG: processed_messages or completed item with matching entitlement
  Worker->>MQ: ACK without creating a second entitlement
```

### Redis, APIs and frontend

Redis lock key `orderflow:lock:fulfillment:{orderItemId}` only reduces contention. If Redis is unavailable or the lock is busy, PostgreSQL claiming still runs. Redis is not the correctness authority.

`GET /api/v1/digital-entitlements` and `GET /api/v1/digital-entitlements/:id` are read-only. Entitlements are created only by fulfillment. The dashboard polls while the order is `PENDING`, `PAYMENT_PROCESSING`, `PAID` or `PROCESSING`, and keeps slower polling for unresolved payment timeouts. Polling stops for `COMPLETED`, `PARTIALLY_FAILED`, `FAILED` and `CANCELLED`.

Fulfillment claims, outcomes, duration, retries, leases and finalization transitions are exposed through application metrics and distributed traces, with structured Pino logs as the detailed event trail. Horizontal scaling is safe because claiming, uniqueness and parent-order finalization are enforced in PostgreSQL.

## Subscription fulfillment

Subscription fulfillment reuses the shared claim, lease, retry, recovery and finalization path. `SubscriptionsService` owns activation rules. One subscription exists per customer and product. One immutable activation exists per purchased subscription order item. Duration always comes from `order_items.subscription_duration_days`, never from the current product configuration.

The subscription consumer runs only in `--worker-subscription`, `--worker` and `--all`. Recovery remains in `--worker-recovery`, `--worker` and `--all`. The physical consumer runs in `--worker-physical`, `--worker` and `--all`.

### Business rules

- Initial activation: `startsAt = NOW()`, `expiresAt = NOW() + duration days`, `previousExpiresAt = null`.
- Active extension: keep `startsAt`, set `expiresAt = expiresAt + duration days`.
- Expired reactivation: treat `expiresAt <= NOW()` as expired even if the persisted status is still `ACTIVE`. Restart from `NOW()`. History keeps the previous expiration.
- Cancelled reactivation for this MVP: a newly paid purchase restarts from `NOW()`. Unused cancelled validity is not carried forward. History keeps the previous expiration.
- One purchased day is 24 hours. All timestamps use PostgreSQL `TIMESTAMPTZ` and `NOW()`.

### Subscription fulfillment sequence

```mermaid
sequenceDiagram
  participant MQ as RabbitMQ
  participant Worker as Subscription worker
  participant PG as PostgreSQL
  MQ->>Worker: SUBSCRIPTION_FULFILLMENT_REQUESTED
  Worker->>PG: Check processed_messages
  Worker->>PG: Claim PENDING item for expectedAttempts
  Worker->>PG: BEGIN lock order, payment, item, subscription
  Worker->>PG: Create or extend subscription and insert activation
  Worker->>PG: Complete item, events, finalize, processed_messages
  Worker->>PG: COMMIT
  Worker->>MQ: ACK
```

### Concurrent initial creation

`SELECT FOR UPDATE` cannot lock a missing subscription row. Two first purchases can both observe that no row exists. Correctness uses `UNIQUE (customer_id, product_id)` and `INSERT ... ON CONFLICT DO NOTHING`.

```mermaid
sequenceDiagram
  participant A as Order A
  participant B as Order B
  participant PG as PostgreSQL
  A->>PG: INSERT subscription ON CONFLICT DO NOTHING RETURNING
  B->>PG: INSERT subscription ON CONFLICT DO NOTHING
  A->>PG: insert succeeds, duration already applied
  B->>PG: no row returned
  B->>PG: SELECT subscription FOR UPDATE
  B->>PG: extend locked expires_at and insert activation
```

```sql
INSERT INTO subscriptions (
  id, customer_id, product_id, status, starts_at, expires_at, created_at, updated_at
)
VALUES (
  gen_random_uuid(), $customerId, $productId, 'ACTIVE',
  NOW(), NOW() + ($durationDays * INTERVAL '24 hours'), NOW(), NOW()
)
ON CONFLICT (customer_id, product_id) DO NOTHING
RETURNING id, customer_id, product_id, status, starts_at, expires_at;
```

If the insert returns a row, the purchased duration is already included and must not be applied again.

### Concurrent extension

Order-level locking is not enough because two orders can share one customer/product subscription. After a conflict, the worker locks the existing row and recalculates from that locked state.

```mermaid
sequenceDiagram
  participant A as Order A +30d
  participant B as Order B +30d
  participant PG as PostgreSQL
  Note over PG: remaining validity 10 days
  A->>PG: SELECT subscription FOR UPDATE
  B->>PG: wait
  A->>PG: expires_at = expires_at + 30 days
  A->>PG: COMMIT
  B->>PG: acquire lock, read 40 days remaining
  B->>PG: expires_at = expires_at + 30 days
  Note over PG: remaining validity 70 days
```

```sql
SELECT id, customer_id, product_id, status, starts_at, expires_at
FROM subscriptions
WHERE customer_id = $customerId
  AND product_id = $productId
FOR UPDATE;

UPDATE subscriptions
SET expires_at = expires_at + ($durationDays * INTERVAL '24 hours'),
    updated_at = NOW()
WHERE id = $subscriptionId;
```

Activation insertion, item completion and order finalization share that transaction. If any step fails, the extension rolls back. Redis only reduces contention on one order item. PostgreSQL uniqueness and row locks protect the shared subscription.

### Duplicate messages

```mermaid
sequenceDiagram
  participant MQ as RabbitMQ
  participant Worker as Subscription worker
  participant PG as PostgreSQL
  MQ->>Worker: delivery messageId M1
  Worker->>PG: COMMIT activation and COMPLETED
  MQ->>Worker: redelivery M1 or competing M2
  Worker->>PG: processed_messages or existing activation
  Worker->>MQ: ACK without a second extension
```

RabbitMQ at-least-once delivery does not mean exactly-once processing. Exactly-once business effect comes from `UNIQUE (order_item_id)` on activations, processed messages, atomic claiming and the PostgreSQL transaction.

### Retry and recovery

```mermaid
sequenceDiagram
  participant Recovery as Recovery worker
  participant PG as PostgreSQL
  participant Outbox as Outbox publisher
  participant MQ as RabbitMQ
  Recovery->>PG: expired lease or due retry
  Recovery->>PG: RETRY_PENDING or PENDING plus outbox row
  Outbox->>MQ: SUBSCRIPTION_FULFILLMENT_REQUESTED
```

Transport retries use `orderflow.fulfillment.subscription.retry` and preserve `messageId`. Exhausted transport retries go to `orderflow.fulfillment.subscription.dlq`. Valid unresolved DLQ items stay visible for operational replay. Messages are not replayed automatically.

### Mixed orders

```mermaid
sequenceDiagram
  participant Digital as Digital worker
  participant Sub as Subscription worker
  participant PG as PostgreSQL
  Digital->>PG: complete DIGITAL item
  Sub->>PG: complete SUBSCRIPTION item
  Note over PG: PHYSICAL remains PENDING until the physical worker runs
  Note over PG: order stays PROCESSING
```

### APIs and frontend

`GET /api/v1/subscriptions`, `GET /api/v1/subscriptions/:id` and `GET /api/v1/subscriptions/:id/activations` are read-only. Effective status uses `expiresAt` and cancellation, and list filters apply that status in SQL before pagination. The dashboard subscriptions page reads these APIs. Subscription mutations happen only through fulfillment.

Claiming also requires the message generation:

```sql
UPDATE order_items
SET status = 'PROCESSING', attempts = attempts + 1, processing_token = gen_random_uuid(),
    processing_expires_at = NOW() + ($leaseMs * INTERVAL '1 millisecond')
WHERE id = $orderItemId
  AND status = 'PENDING'
  AND attempts = $expectedAttempts
  AND attempts < max_attempts
RETURNING *;
```

Legacy initial messages without `expectedAttempts` are treated as generation 0. They cannot authorize a later retry generation.

## Physical fulfillment

Physical fulfillment reuses the shared claim, lease, retry, recovery and finalization path. `InventoriesService` owns atomic stock changes. `ShipmentsService` owns simulated shipment creation. `PhysicalService` runs the fulfillment transaction. Payment happens before fulfillment, so insufficient stock can fail an item after a successful payment. The MVP keeps successful item effects and records failed items. It does not refund the order.

The physical consumer runs in `--worker-physical`, `--worker` and `--all`. Physical recovery stays disabled unless `PHYSICAL_RECOVERY_ENABLED=true`. `--all` and `--worker` start both the physical consumer and fulfillment recovery in the same process.

```mermaid
sequenceDiagram
  participant MQ as RabbitMQ
  participant Worker as Physical worker
  participant PG as PostgreSQL
  MQ->>Worker: PHYSICAL_FULFILLMENT_REQUESTED
  Worker->>PG: Check processed_messages
  Worker->>PG: Claim PENDING item for expectedAttempts
  Worker->>PG: COMMIT claim
  Worker->>PG: BEGIN lock order, payment, item, inventory, reservation, shipment
  Worker->>PG: Reserve inventory, create shipment, confirm reservation
  Worker->>PG: Complete item, events, finalize, processed_messages
  Worker->>PG: COMMIT
  Worker->>MQ: ACK
```

### Transaction boundaries and lock ordering

The shared item claim commits before fulfillment starts. The fulfillment transaction never waits on RabbitMQ. Lock ordering is:

```text
Order → Payment → Order Item → Inventory → Reservation → Shipment
```

Quantity and product identity always come from the persisted order item. RabbitMQ payloads are not trusted for stock changes.

### Atomic reservation, confirmation and release

```sql
UPDATE inventories
SET
  available_quantity = available_quantity - $quantity,
  reserved_quantity = reserved_quantity + $quantity,
  updated_at = NOW()
WHERE product_id = $productId
  AND available_quantity >= $quantity
RETURNING *;
```

Each order item has at most one reservation. `RESERVED` does not decrement available stock again. `CONFIRMED` is not reserved or confirmed again. `RELEASED` can be reused only by a valid later processing attempt. Confirmation decreases `reserved_quantity` and leaves `available_quantity` unchanged:

```sql
UPDATE inventories
SET
  reserved_quantity = reserved_quantity - $quantity,
  updated_at = NOW()
WHERE id = $inventoryId
  AND reserved_quantity >= $quantity
RETURNING *;
```

Release is used for unexpected historical `RESERVED` rows during authorized recovery. Confirmed reservations are not released. Completed shipments are not restocked. A shipment-creation failure inside the fulfillment transaction rolls the reservation back automatically.

### Shipment simulation and insufficient stock

One shipment is created per physical order item with a stable tracking code derived from the order item id. Successful simulated status is `CREATED`. The order item completes at that point and does not wait for `SHIPPED` or `DELIVERED`. Insufficient stock is a business failure with reason `INSUFFICIENT_INVENTORY`. The item is marked `FAILED`, the parent order is recalculated, the processed message is recorded, and the delivery is acknowledged. Ordinary insufficient-stock failures are not dead-lettered.

### Idempotency, retry, recovery and DLQ

Duplicate message ids and competing message ids for the same completed item verify the confirmed reservation and shipment, then acknowledge without changing inventory. Transport retries use `orderflow.fulfillment.physical.retry` and preserve `messageId`. Exhausted transport retries and invalid messages go to `orderflow.fulfillment.physical.dlq`. There is no automatic DLQ replay.

Authorize physical processing with:

```bash
PHYSICAL_RECOVERY_ENABLED=true node backend/dist/main.js --all
PHYSICAL_RECOVERY_ENABLED=true node backend/dist/main.js --worker-recovery
```

### Known limitations

Redis is optional and is not required for inventory correctness. Shipment creation is simulated internally. Financial compensation is not implemented. Physical recovery remains gated by `PHYSICAL_RECOVERY_ENABLED`.

## Manual fulfillment retry

Manual retry lives in `OrdersModule` and reuses the existing claim, outbox, recovery and finalization path. It does not retry payment, create a new charge, or introduce tables, queues or a separate module.

```http
POST /api/v1/orders/:id/retry
POST /api/v1/orders/:id/items/:itemId/retry
```

Both endpoints require JWT authentication. HTTP 202 means retry work was scheduled. Workers still fulfill the items asynchronously. HTTP 404 covers a missing order or an item that does not belong to that order. HTTP 409 covers ineligible retries and duplicate concurrent requests.

### Eligibility and state transitions

The order must exist, payment must be `SUCCEEDED`, and the order must not be `CANCELLED` or `COMPLETED`. Eligible items are `FAILED` and have a retryable failure reason. `INSUFFICIENT_INVENTORY` is retryable. Integrity failures, invalid relationships and inconsistent persisted effects are not. `COMPLETED`, `CANCELLED`, `PENDING`, `PROCESSING` and `RETRY_PENDING` items are not retried. Automatic recovery remains responsible for `RETRY_PENDING`.

Manual retry performs `FAILED → PENDING`. It preserves `attempts`, product snapshots, historical events, processed messages and successful fulfillment effects. It clears the processing lease, `nextRetryAt`, `completedAt` and the current item `failureReason`. A paid `FAILED` or `PARTIALLY_FAILED` order may reopen to `PROCESSING`. A `PROCESSING` order can accept retry of remaining eligible failed items. `OrderFinalizationService` still refuses ordinary terminal reopenings; only this explicit retry path sets the parent order back to `PROCESSING`. After workers finish, the existing finalizer writes `COMPLETED`, `FAILED` or `PARTIALLY_FAILED`.

### Attempt budget and stale messages

Attempts stay monotonic:

```text
newMaxAttempts = min(max(currentMaxAttempts, currentAttempts + additionalAttempts), maxTotalAttempts)
```

`MANUAL_RETRY_ADDITIONAL_ATTEMPTS` defaults to 3. `MANUAL_RETRY_MAX_TOTAL_ATTEMPTS` defaults to 12. Retry is rejected when current attempts have reached the lifetime limit or no remaining budget exists. An existing `maxAttempts` value is never lowered, including historical rows that already exceed the configured lifetime limit. The retry API does not increment `attempts`. The worker increments attempts only after a successful claim.

RabbitMQ messages keep `expectedAttempts`. After retry, `expectedAttempts` equals the preserved attempts value. Older messages cannot claim the new generation because claim requires `attempts = expectedAttempts`. Each retry inserts a new outbox row and a new message id.

### Transaction, locking and concurrency

Retry scheduling uses one PostgreSQL transaction. Redis is not required. Network calls stay outside the transaction. Lock ordering is:

```text
Order → Payment → Order Items
```

Multiple items are locked in ascending id order. Physical retries then lock inventory, reservation and shipment rows and reject confirmed reservations, live `RESERVED` rows and existing shipments. Digital and subscription retries reject an existing entitlement or activation.

The first successful request changes `FAILED` to `PENDING` and writes one `RETRY_SCHEDULED` event plus one outbox event per item. Concurrent duplicates observe the new status and return HTTP 409. They do not replay the original HTTP response. No idempotency table is added.

Outbox event types remain `DIGITAL_FULFILLMENT_REQUESTED`, `SUBSCRIPTION_FULFILLMENT_REQUESTED` and `PHYSICAL_FULFILLMENT_REQUESTED`. The API does not publish to RabbitMQ. Payment retry and refunds are outside this phase.

## Order cancellation

Order cancellation lives in `OrdersModule`. It does not introduce tables, queues, workers or refunds.

```http
POST /api/v1/orders/:id/cancel
```

The endpoint requires JWT authentication. Authenticated customers share the same demonstration dashboard, matching the existing access policy. HTTP 200 is returned for a successful cancellation and for an already cancelled order. HTTP 404 is returned for a missing order. HTTP 409 is returned when cancellation is no longer allowed.

### Eligibility

Cancellation is allowed only when all of the following are true:

- Order status is `PENDING`.
- Payment status is `PENDING`.
- Payment processing has never started.
- Payment attempts are zero.
- Every order item is still `PENDING`.
- No digital entitlement, subscription activation, inventory reservation or shipment exists.

Cancellation is rejected when payment is `PROCESSING`, `SUCCEEDED`, `FAILED`, `TIMEOUT` or otherwise unresolved. Paid, processing, completed, failed and partially failed orders cannot be cancelled. Paid orders cannot be cancelled because refunds are outside this MVP.

### Transaction, locking and races

Cancellation uses one PostgreSQL transaction. Redis is not required. Lock ordering is:

```text
Order → Payment → Order Items
```

Items are locked in ascending id order. After the locks are held, eligibility is revalidated. Guarded updates then set the order to `CANCELLED`, the pending payment to `CANCELLED`, and pending items to `CANCELLED`. Amount, reference, attempts and audit history stay unchanged. One `ORDER_CANCELLED` event is appended in the same transaction.

The payment worker claim and payment recovery also lock the parent order first, then the payment. Two race outcomes are possible:

- Cancellation commits first: the payment stays `CANCELLED` with zero attempts and is never charged.
- Payment claim commits first: the payment is `PROCESSING` and cancellation returns HTTP 409.

Duplicate cancellation requests return the existing cancelled state. Concurrent cancellation requests produce exactly one `ORDER_CANCELLED` event. An already paid order is never cancelled.

### Outbox, recovery and idempotency

Order creation still writes `PAYMENT_REQUESTED` in the same transaction as the order. Cancellation does not delete that historical outbox row. If the event is published later, or a duplicate delivery arrives, the payment worker treats the cancelled order as a no-op, records the processed message where appropriate, and acknowledges only after the database transaction commits. Valid cancelled-order messages are not sent to the DLQ.

Recovery ignores cancelled payments. Stale pending recovery only selects `PENDING` payments whose parent order is still `PENDING`. A cancelled payment cannot be recovered, reconciled or charged later.

## Load and failure verification

- **Load testing.** `load-tests/` contains seven native k6 scenarios: smoke, normal mixed load, stress, spike, idempotency, inventory concurrency and end-to-end lifecycle timing. They exercise the shared API on port 3000 with unique run-scoped records against PostgreSQL `orderflow`, Redis DB `0` and RabbitMQ vhost `/`, without resetting shared state. Current measurements, thresholds, SQL invariant checks, observed bottlenecks and the separately archived isolated benchmark are in [`load-testing-report.md`](load-testing-report.md); setup and invariant queries are in [`../load-tests/README.md`](../load-tests/README.md). Results are local single-machine observations, not production capacity claims.
- **Failure and reliability verification.** The dated [`final-reliability-verification.md`](final-reliability-verification.md) and [`pre-submission-hardening-report.md`](pre-submission-hardening-report.md) record the executed failure tests and fixes: temporary Redis, RabbitMQ and PostgreSQL outages; worker termination during payment processing; outbox publisher termination; duplicate message delivery; graceful shutdown; expired lease recovery; OTP/password-reset races; cache stampedes; and E2E/regression suites. The top Phase 4/5 sections of the reliability report are the latest verification and use the shared `orderflow` database, Redis DB `0` and vhost `/`; earlier dated sections preserve isolated test environments and their historical measurements.

## Design decisions, trade-offs and limitations

- **Modular monolith with role flags.** One entry point and one codebase keep deployment simple; API and workers share the same build and can run together (`--all`, the optional single-process demo) or split into containers for independent scaling. The shared Prisma pool (`POSTGRES_POOL_MAX`, default 10 per process) is a deliberate capacity trade-off: `--all` uses one pool for API and workers, while the split Compose deployment gives each role its own pool and connection budget.
- **PostgreSQL is the correctness authority.** Idempotency, item/payment ownership, leases, inventory reservation and final order status all use SQL transactions, conditional updates, row locks, `SKIP LOCKED` where batches are independent, and unique/CHECK constraints. Redis locks and caches reduce contention only; message duplicates and worker crashes are tolerated by database state rather than broker guarantees.
- **Transactional outbox over dual writes.** Business writes and outbox rows commit atomically; publication is at-least-once with publisher confirms, lease recovery and exponential backoff. The cost is duplicate external publication after crashes and a single outbox relay throughput ceiling in `--all`; `messageId` is the stable deduplication identity and queue/consumer state remains inspectable. No automatic DLQ replay is provided.
- **Pay before fulfillment, retain partial effects.** Payment is simulated deterministically and never charged twice by persisted claim state; fulfillment happens after success, so physical stock can fail after payment. Successful digital/subscription/physical effects are kept and failed items are visible; refunds, compensation and stock release of completed shipments are deliberately out of scope. Manual retry can reopen eligible failed items without recharging.
- **Cancellation scope.** Cancellation is limited to unpaid orders with zero payment attempts and all items still pending; paid orders require refunds, which are not implemented. Recovery workers are required in split deployments for expired leases and due retries.
- **Authentication scope.** JWT Bearer auth protects APIs, but all authenticated customers share one demonstration dashboard; there is no RBAC, tenant isolation, refresh token, session table or logout revocation. Passwords use Argon2id; simulated password-reset OTPs are logged locally and no SMS provider exists. Tokens live in `localStorage`; XSS exposure is accepted for the demo.
- **Observability scope.** Metrics, traces and dashboards are implemented for local demonstration, with bounded labels and best-effort export. They are not production SLO enforcement, financial accounting or durable trace storage. Prometheus/Grafana/Collector/Jaeger are optional and may be stopped without affecting business traffic.
- **Benchmarks are local.** Load and failure results in the dated reports were measured on one development machine with Docker Desktop and one `--all` process; they are not production capacity claims. The latest shared-resource k6 run and the archived isolated benchmark are clearly separated in `docs/load-testing-report.md`.
