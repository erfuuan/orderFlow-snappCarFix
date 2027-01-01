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

CLI flags decide which parts of the application a process runs. `src/common/app-mode.ts` parses the flags. A process-mode flag is required; omitted flags do not start the API or any consumer.

- `--all` starts the HTTP API and every worker: payment, digital, subscription, physical, outbox and recovery.
- `--worker` starts every worker in one process without the HTTP API.
- Standalone `--worker-*` flags remain available and can be combined.
- `--backend` starts the HTTP API only.

Each consumer queue and recovery cron is registered once in a process. When the backend role is enabled the app starts with `NestFactory.create()`. Otherwise it starts with `NestFactory.createApplicationContext()` and opens no HTTP port.

`ScheduleModule` is registered only when at least one worker is enabled. Consumers and scheduled jobs must be gated on their own role inside their feature module:

`src/common/app-mode.ts` parses the flags. A process-mode flag is required; omitted flags do not start the API or any consumer. `--all` starts the HTTP API and every worker: payment, digital, subscription, physical, outbox and recovery. `--worker` starts every worker in one process without the HTTP API. Standalone `--worker-*` flags remain available and can be combined. Each consumer queue and recovery cron is registered once in a process. When the backend role is enabled the app starts with `NestFactory.create()`. Otherwise it starts with `NestFactory.createApplicationContext()` and opens no HTTP port.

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

`AuthModule` is registered only when the HTTP backend is enabled. Worker processes do not load HTTP authentication. A global JWT guard requires a Bearer access token unless the handler is marked `@Public()`. Public HTTP endpoints are signup, login, health checks and `GET /api/v1`. Swagger and Scalar stay reachable for local development.

Signup requires first name, last name, phone and password. It hashes the password with Argon2id, creates the customer through `CustomersService`, and returns an access token. Login uses phone and password, verifies the hash, and rejects customers that have no password. The JWT uses HS256, expires according to `JWT_EXPIRES_IN` (maximum `7d`), and carries the customer ID in `sub` plus the Redis token version in `tv`. The guard verifies signature, algorithm and expiration, confirms that the customer still exists, then compares `tv` with `auth:tokenver:{customerId}`. A missing Redis key is version `0`. Redis errors return HTTP 503. Password reset increments the version and expires the key after 8 days. Redis data loss can restore version `0` and is not treated as durable revocation.

Forgot-password stores a hashed OTP in Redis and logs a simulated code. Reviewers retrieve it from application logs (`Simulated SMS OTP`). Simulation is enabled in local development, compiled runs and Docker. The OTP is consumed atomically before the password hash is written. A later password-update failure requires a new OTP. Auth rate limits fail closed with HTTP 503 when Redis is unavailable. Order-creation rate limiting still fails open because PostgreSQL protects idempotency.

This is authentication for a shared demonstration dashboard. Authenticated customers can read and operate the same synthetic data. There are no roles, permissions or tenant isolation. Do not treat this access model as suitable for production customer data.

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

Payment processing is at-least-once messaging plus idempotent PostgreSQL business effects. PostgreSQL remains the source of truth. The payment consumer runs only in `--worker-payment` and `--all`. Recovery runs only in `--worker-recovery` and `--all`. Backend-only mode does not consume payment messages.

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

Custom metrics infrastructure is not added. Payment outcomes, retries, dead letters, ownership loss and unresolved reconciliations are recorded in structured Pino logs. Dashboard revenue continues to use successful payments with `paidAt`. The dashboard overview cache keeps its bounded 60 to 180 second TTL and is not invalidated on payment commit, so revenue can lag by that TTL.

The message envelope is versioned. `messageId` is the outbox row id and stays stable across retries. `correlationId` is the order id. `occurredAt` is the original outbox creation time. Existing payload fields are preserved.

RabbitMQ publishing uses a dedicated confirm channel, `mandatory: true`, bounded confirm and drain waits, and treats `channel.publish() === false` as backpressure rather than success. A mandatory return fails the publication even if a confirm later arrives.

## Availability and shutdown

Processes start even when a dependency is down and keep reconnecting in the background. Liveness stays green while readiness reports the outage. This also lets application containers start before the infrastructure, which runs in a separate Compose project.

On `SIGINT` or `SIGTERM`, the outbox publisher, payment recovery and fulfillment recovery stop scheduling and claiming, then wait for in-flight work. Payment and digital consumers cancel RabbitMQ consumption, wait up to the configured shutdown timeout for in-flight handlers, and leave unfinished deliveries eligible for redelivery. Unfinished fulfillment claims remain recoverable after lease expiration. The HTTP server closes after that, and the database, Redis and RabbitMQ connections close last.

## Database

PostgreSQL is the source of truth. Inject `PrismaService` directly. The schema lives in `src/database/schema.prisma` and migrations go to `src/database/migrations`. The generated client is not committed.

The runtime image includes the Prisma CLI, so migrations can be applied with:

```bash
docker compose --env-file .env -f deploy/apps/docker-compose.yml run --rm --entrypoint node_modules/.bin/prisma backend migrate deploy
```

## Redis

`RedisService` exposes the shared `client` for caching, `createLock()` for short-lived locks (60 seconds at most) and `consumeRateLimit()` for fixed-window limits. Commands fail fast while Redis is unavailable. Locks reduce contention and do not replace database constraints or transactions. Order creation uses this limiter and fails open if Redis is down, because PostgreSQL unique constraints provide idempotency.

## RabbitMQ

- `RabbitmqService` owns one connection per process and reconnects with capped exponential backoff (0.5s to 30s, with jitter). On every connection and reconnection it marks the connection ready, then runs publisher setup before consumer setup.
- `RabbitmqProducer.publish()` sends persistent JSON over a dedicated confirm channel, waits for a publisher confirm, honours mandatory returns and drain backpressure, and resolves only when the broker accepted a routable message. It rejects immediately while the broker is unavailable. Consumers start only after this confirm publisher is ready.
- `RabbitmqConsumerHost.register()` must be called in a constructor or `onModuleInit`. Each consumer gets its own channel and prefetch. Handlers acknowledge manually on the delivering channel. Reconnect replaces the previous consumer instead of registering a second one. A thrown error rejects the message without requeueing, so payment retry and dead-letter transfers are performed explicitly by the payment consumer.
- If a retry or dead-letter publication fails, the original delivery is not acknowledged. The consumer waits the existing transport retry delay, then requeues the message so the broker can redeliver it without a hot loop.

## Observability

Logs are written by Pino. When `NODE_ENV=development` they are formatted as colored single lines by `pino-pretty`; otherwise they stay structured JSON. Request logs omit headers and query strings. NestJS Observe telemetry is enabled only when `OBSERVE_APP_KEY` and `OBSERVE_APP_SECRET` are set.

## Prometheus automatic target discovery

Prometheus target discovery is configured through the `MONITORING_MODE` environment variable. Two modes are supported:

### `MONITORING_MODE=local` (development)

Selected when running a single process on the host machine. Prometheus scrapes `host.docker.internal` for application metrics. The local config (`deploy/monitoring/prometheus/prometheus.local-physical.yml`) includes:

- `orderflow-local`: scrapes `host.docker.internal:9100` for the `--all` (or `--backend`) process, which includes all workers (payment, digital, subscription, physical, outbox, recovery).
- Optional `orderflow-physical`: when a standalone `--worker-physical` process is also running on port `9104`, add `prometheus.local-physical.yml` on top of the base config. Do not scrape both the local and Docker files simultaneously.

### `MONITORING_MODE=docker` (default, split deployments)

Selected when running in Docker Compose with separate services. Prometheus uses `deploy/monitoring/prometheus/prometheus.docker.yml`, which discovers workers via Docker Compose service names (`worker-payment:9100`, `worker-digital:9100`, `worker-subscription:9100`, `worker-physical:9100`, `worker-outbox:9100`, `worker-recovery:9100`). The backend service is scraped at `backend:9100`.

**Key points:**

- Automatic discovery without restarting Prometheus: switching `MONITORING_MODE` between `local` and `docker` only requires a Prometheus restart to reload the configuration file. The Prometheus Docker service reads the config on startup; to switch modes at runtime, send SIGHUP or restart the Prometheus container.
- Do not scrape the local and Docker files at the same time — they target different deployment topologies and may produce duplicate or conflicting series.
- In Docker deployments, infrastructure, application and monitoring containers share the external `orderflow-network`, which `infra:up`, `app:up` and `monitoring:up` create automatically when missing. Worker ports are not published to the host; Prometheus scrapes on that network.
- Local development uses `host.docker.internal:9100` so the host's Prometheus can reach processes running outside Docker.

Monitoring mode is set via `MONITORING_MODE=${MONITORING_MODE:-docker}` in `deploy/monitoring/docker-compose.yml`. The `PROMETHEUS_PORT` (`9090`) and `GRAFANA_PORT` (`3002`) are also configurable through environment variables.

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

The digital consumer runs only in `--worker-digital` and `--all`. Recovery runs only in `--worker-recovery` and `--all`. Backend-only mode does not consume fulfillment messages.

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

Custom metrics infrastructure is not enabled. Structured logs and in-process counters are the current visibility path. Horizontal scaling is safe because claiming, uniqueness and parent-order finalization are enforced in PostgreSQL.

## Subscription fulfillment

Subscription fulfillment reuses the shared claim, lease, retry, recovery and finalization path. `SubscriptionsService` owns activation rules. One subscription exists per customer and product. One immutable activation exists per purchased subscription order item. Duration always comes from `order_items.subscription_duration_days`, never from the current product configuration.

The subscription consumer runs only in `--worker-subscription` and `--all`. Recovery remains in `--worker-recovery` and `--all`. The physical consumer runs in `--worker-physical` and `--all`.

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

The physical consumer runs in `--worker-physical` and `--all`. Physical recovery stays disabled unless `PHYSICAL_RECOVERY_ENABLED=true`. `--all` starts both the physical consumer and fulfillment recovery in the same process.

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
## Dynamic local Prometheus discovery

Local application processes now bind their metrics listener with `server.listen(0)` when `METRICS_PORT` is not set. The listener callback obtains the allocated port and only then atomically writes one Prometheus file-SD registration under `deploy/monitoring/prometheus/targets/`. Each JSON target includes `execution_mode`, `service_name`, `process`, and a unique `instance`, plus PID metadata used for stale cleanup. Graceful shutdown closes the listener and removes its own file; startup removes only files whose recorded PID is no longer alive, so active registrations are never deleted.

`deploy/monitoring/prometheus/prometheus.yml` reads `targets/*.json` with `file_sd_configs` and the monitoring Compose service mounts that directory read-only. Prometheus therefore notices new and removed local processes on its normal file-SD refresh interval without a restart. RabbitMQ and Prometheus self-scrape jobs remain static, and the Docker configuration remains static because Docker services have stable DNS names and explicit port 9100 bindings.
