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

[Getting started](#getting-started) · [Process modes](#process-modes) · [Commands](#commands) · [Architecture](docs/architecture.md)

</div>

## Overview

OrderFlow is a NestJS modular monolith. One codebase, one entry point and one Docker image run as an HTTP API, as individual workers, as all workers in a single process without the HTTP API, or as both. CLI flags choose the role of each process.

The project currently provides process modes, validated configuration, database and messaging infrastructure, a transactional outbox publisher, an asynchronous payment worker with recovery and reconciliation, a shared fulfillment module, digital, subscription and physical fulfillment workers, health checks, structured logging, Docker setup, and REST APIs for customers, products, orders, payments, digital entitlements, subscriptions, inventories and shipments. Successful payments create durable fulfillment outbox events. Digital, subscription and physical items are fulfilled asynchronously. Payment happens before fulfillment, so an insufficient-stock failure can occur after a successful payment. The MVP keeps successful item effects and records failed items without automatically refunding the order. Paid failed items can be scheduled for manual fulfillment retry without charging the customer again.

Monetary values are stored as PostgreSQL `BIGINT` amounts in whole Iranian Toman (تومان). API requests send prices as non-negative integer strings, and responses return the same integer strings. Floating-point arithmetic is not used.

## Tech stack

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

## Getting started

You need Node.js 22.22.3 (see `.nvmrc`) and Docker with Docker Compose v2. The backend and frontend images use the same pinned Node.js 22.22.3 runtime.

```bash
# Recommended reproducible install: uses the committed package-lock.json for each app
npm ci --prefix backend
npm ci --prefix frontend-app
npm run infra:init   # creates the Docker network/volumes and copies .env.example to .env (fixed local demo credentials in the current template)
npm run infra:up     # starts PostgreSQL, Redis and RabbitMQ and waits until they are healthy
npm run prisma:deploy --prefix backend  # apply migrations to the development database
npm run db:seed      # optional deterministic sample data
npm run dev:backend  # API only; use --all or --worker for other process modes
npm run dev:frontend-app # runs the dashboard on http://localhost:3001
```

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

### Run everything in Docker

Infrastructure must already be healthy (`infra:up`). The application Compose file joins the shared external `orderflow-network` and does not start PostgreSQL, Redis or RabbitMQ itself. After migrations are applied, start the API and each worker in its own container:

```bash
npm run app:up
```

All Docker Compose projects (`deploy/infra`, `deploy/apps` and `deploy/monitoring`) attach every container to the single external network `orderflow-network`. `infra:up`, `app:up` and `monitoring:up` create that network automatically when it is missing. Service names remain resolvable on the shared network (for example `postgres`, `redis`, `rabbitmq`, `backend`, `worker-payment`, `prometheus` and `jaeger`), so Prometheus scraping and inter-service communication use the same DNS names as before. Existing host port mappings are unchanged.

## Process modes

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

## Commands

From the repository root:

| Command | Description |
| --- | --- |
| `npm ci --prefix backend` / `npm ci --prefix frontend-app` | Recommended reproducible dependency installation from the committed lockfiles (the backend install also runs `prisma generate`) |
| `npm run install:all` | Convenience `npm install` alias for backend and frontend; use when intentionally updating dependencies rather than for reproducible installs |
| `npm run network:ensure` | Create the shared `orderflow-network` if it is missing (idempotent) |
| `npm run infra:init` | Prepare network, volumes and `.env` (idempotent) |
| `npm run infra:up` / `infra:down` / `infra:restart` / `infra:logs` / `infra:status` / `infra:ps` / `infra:config` | Manage infrastructure containers (data is kept) |
| `npm run dev:backend` | Start the API only in watch mode |
| `npm run dev:backend --worker` | Start every worker in watch mode without the API |
| `npm run dev:backend --all` | Start the API and every worker in watch mode |
| `npm run dev:frontend-app` | Start the Next.js dashboard on port 3001 |
| `npm run dev:all` | Start the backend and frontend together |
| `npm run build` / `lint` / `test` / `test:e2e` | Build, lint and test the backend |
| `npm run test:load:smoke` / `test:load:normal` / `test:load:stress` / `test:load:spike` / `test:load:idempotency` / `test:load:inventory` / `test:load:e2e` | Run native k6 load-test scenarios against the shared API with unique run data (requires the `k6` binary; see [Load testing](#load-testing)) |
| `npm run prisma:deploy --prefix backend` | Apply committed migrations |
| `npm run db:seed` | Insert deterministic sample customers, products and inventory |
| `npm run build:frontend-app` | Production build of the dashboard |
| `npm run app:up` / `app:down` | Run the API, workers and frontend in containers |
| `npm run monitoring:up` / `monitoring:down` / `monitoring:restart` / `monitoring:logs` / `monitoring:status` / `monitoring:ps` / `monitoring:config` | Start, stop, inspect or render the optional monitoring stack |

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

After the infrastructure is up and migrations are applied:

```bash
npm run db:seed
```

Running the seed again does not duplicate customers or products and does not reset inventory counters.

`POST /api/v1/seed-data` is public and does not require a Bearer token. It accepts `customerCount`, `productCount`, `orderCount` (defaults 100/40/300) and `clearExistingData` (default false), then asynchronously appends Persian automotive demonstration data through the existing customer, product and order workflows. `GET /api/v1/seed-data/status` reports progress and the last result. A destructive reset requires a direct loopback request plus `X-Confirm-Reset: true`; forwarded IP headers are not trusted. Concurrent generation returns HTTP 409 and repeated calls are rate limited. Full payment and fulfillment across all 14 tables needs a process that is running the workers, such as `--all`.

## Configuration

All configuration lives in the root `.env` file. See [`.env.example`](.env.example) for every variable. Variables already set in the environment override the file, and the application refuses to start when required values are missing or invalid. The current `.env.example` uses fixed local demonstration credentials (`orderflow` for local services and the local Grafana account) and a fixed development JWT secret; `infra:init` only auto-generates values for entries that are blank or still set to `change-me`. Replace these values for any non-local deployment.

RabbitMQ uses the default vhost `/`. `RABBITMQ_VHOST` exists in `.env.example`/validation for compatibility, but the current configuration fixes the connection vhost to `/`.

| Service | Default port |
| --- | --- |
| HTTP API | `3000` |
| PostgreSQL | `5432` |
| Redis | `6379` |
| RabbitMQ | `5672` |
| RabbitMQ management UI | [`15672`](http://localhost:15672) |

`POST /api/v1/orders` uses a Redis fixed-window limit (`ORDER_CREATE_RATE_LIMIT` requests per `ORDER_CREATE_RATE_LIMIT_WINDOW_MS`, default 30 per 60 seconds) keyed by the TCP client address. Unverified proxy headers such as `X-Forwarded-For` are ignored. The API returns HTTP 429 when the limit is exceeded. Rate limiting is not used for idempotency. If Redis is unavailable, the limiter fails open: order creation continues and PostgreSQL remains the source of idempotency.

## Authentication

This MVP adds customer authentication only. Signup and login issue a JWT access token. Send it as `Authorization: Bearer <accessToken>`. Health endpoints, signup, login, forgot-password, reset-password, service metadata, `POST /api/v1/seed-data`, `GET /api/v1/seed-data/status` and local API docs stay public. Other HTTP APIs require a valid token.

`JWT_SECRET` must be at least 32 characters. `JWT_EXPIRES_IN` defaults to `24h` and cannot exceed `7d`. Tokens use HS256. The payload contains `sub` with the customer ID and `tv` with the Redis token version. Passwords are stored as Argon2id hashes on the existing `customers` table. Customers created by the original seed or customer APIs keep a null hash and cannot log in until a password is set by signup of a new account. Signup requires first name, last name, phone and password. Signup never attaches a password to an existing phone.

Login uses phone and password. Login, signup, forgot-password and reset-password reuse the Redis fixed-window limiter (`AUTH_LOGIN_RATE_LIMIT`, `AUTH_SIGNUP_RATE_LIMIT`, `AUTH_RATE_LIMIT_WINDOW_MS`). If that Redis limiter is unavailable, authentication endpoints return HTTP 503 instead of skipping the limit. Invalid login always returns the same `Invalid phone or password` message.

Password reset is simulated. `POST /api/v1/auth/forgot-password` stores an HMAC of a 6-digit OTP in Redis for 120 seconds and writes `Simulated SMS OTP phone=... otp=...` to the application log. Reviewers can retrieve the code from local backend logs or `docker compose --env-file .env -f deploy/apps/docker-compose.yml logs backend`. Simulation stays enabled in Docker even though the container sets `NODE_ENV=production`. No real SMS provider is integrated. The OTP is single-use, limited to 5 failed attempts, and consumed before the password update so concurrent reuse is impossible. If the later password write fails, request a new OTP.

Successful password reset increments `auth:tokenver:{customerId}` in Redis and sets an 8-day expiry on that key. Existing tokens with an older `tv` are rejected. Redis AOF is enabled and the eviction policy is `noeviction`. This does not guarantee revocation after Redis data loss: a missing key is treated as version `0`. If Redis cannot be reached, JWT validation returns HTTP 503 instead of treating the token as version `0`. Password reset returns HTTP 503 when session invalidation fails.

The dashboard token stays in `localStorage`. There are no cookies, refresh tokens or session tables.

To create an optional demonstration customer, set both `DEMO_CUSTOMER_PHONE` and `DEMO_CUSTOMER_PASSWORD` in `.env`, then run `npm run db:seed`. Seed creates that customer only when the phone is unused. Repeated seed runs do not change an existing customer or password hash.

The dashboard stores the access token in `localStorage` under `orderflow_access_token`. Logout is client-side: it removes the token, clears cached dashboard data and returns to `/login`. There is no logout API or token blacklist. Previously issued tokens stay valid until they expire or a password reset increments the Redis token version.

LocalStorage tokens are exposed to XSS. Authenticated customers share the same demonstration dashboard. This is not customer-level authorization and is not suitable for production customer data. Split worker deployments must include `--worker-recovery`. Fulfillment consumers ACK a delivery that finds an item already `PROCESSING`, including an expired lease, because PostgreSQL recovery owns that durable state. The recovery worker is required; without it those items would stay `PROCESSING`.

The payment consumer runs only in `--worker-payment`, `--worker` and `--all`. Payment recovery runs only in `--worker-recovery`, `--worker` and `--all`. The digital consumer runs only in `--worker-digital`, `--worker` and `--all`. The subscription consumer runs only in `--worker-subscription`, `--worker` and `--all`. The physical consumer runs only in `--worker-physical`, `--worker` and `--all`. Fulfillment recovery runs only in `--worker-recovery`, `--worker` and `--all` and recovers DIGITAL and SUBSCRIPTION items. Physical recovery stays disabled unless `PHYSICAL_RECOVERY_ENABLED=true`. `--all` and `--worker` start the physical consumer and the recovery worker in the same process; `--worker` omits the HTTP API. Backend-only mode (including the no-flag default) does not consume payment or fulfillment messages and schedules no recovery work. Each consumer and recovery cron is registered once in a process, even when several worker flags are combined.

Physical recovery can be enabled on `--all`, `--worker` or on the standalone recovery worker:

```bash
PHYSICAL_RECOVERY_ENABLED=true npm run start --prefix backend -- --all
PHYSICAL_RECOVERY_ENABLED=true npm run start --prefix backend -- --worker
PHYSICAL_RECOVERY_ENABLED=true npm run start --prefix backend -- --worker-recovery
```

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

## Manual fulfillment retry

Paid orders with eligible `FAILED` items can be retried without charging the customer again:

```http
POST /api/v1/orders/:id/retry
POST /api/v1/orders/:id/items/:itemId/retry
```

Both endpoints require a Bearer token and return HTTP 202 when retry work is scheduled. HTTP 202 means the retry was accepted, not that fulfillment has completed. HTTP 404 is returned for a missing order or an item that does not belong to the order. HTTP 409 is returned when retry is not allowed or no eligible failed items exist.

An item is eligible only when the order is not `CANCELLED` or `COMPLETED`, payment is `SUCCEEDED`, the item is `FAILED`, the failure reason is not an integrity error, persisted fulfillment effects are consistent, and the lifetime attempt limit has not been reached. `INSUFFICIENT_INVENTORY` is eligible. `RETRY_PENDING` items stay with automatic recovery. Completed, cancelled, pending and processing items are not retried.

Retry scheduling runs in one PostgreSQL transaction and locks `Order → Payment → Order Items`. Eligible items move from `FAILED` to `PENDING`. Attempts are never reset. `maxAttempts` becomes `min(max(currentMaxAttempts, currentAttempts + MANUAL_RETRY_ADDITIONAL_ATTEMPTS), MANUAL_RETRY_MAX_TOTAL_ATTEMPTS)` and is never lowered. The worker increments attempts only after it claims the item. Each scheduled item writes a `RETRY_SCHEDULED` event with `trigger: MANUAL` and a new fulfillment outbox event whose `expectedAttempts` equals the current attempts value.

Concurrent duplicate requests are rejected with HTTP 409 rather than replaying the original response. The first successful request moves the item to `PENDING`; later requests observe that status and stop. Successful digital entitlements, subscription activations, reservations and shipments are left unchanged. Payment retry and refunds are outside this phase.

## Order cancellation

Unpaid orders can be cancelled before payment processing starts:

```http
POST /api/v1/orders/:id/cancel
```

The endpoint requires a Bearer token and returns HTTP 200 with the current order details. HTTP 200 is also returned when the order is already cancelled. HTTP 404 is returned for a missing order. HTTP 409 is returned when cancellation is no longer allowed.

Cancellation is allowed only when the order is `PENDING`, the payment is `PENDING` with zero attempts, payment processing has never started, every item is still `PENDING`, and no fulfillment effects exist. Processing, successful, failed, timed-out, paid, completed and partially failed orders are rejected. Paid orders cannot be cancelled because refunds are outside this MVP.

Cancellation runs in one PostgreSQL transaction and locks `Order → Payment → Order Items`. Items are locked in ascending id order. The payment is marked `CANCELLED` rather than `FAILED`. Amount, reference, attempts and audit history are preserved. One `ORDER_CANCELLED` event is recorded. Duplicate and concurrent requests return the existing cancelled state and do not create a second event.

The payment worker and payment recovery use the same parent-order-first lock order. If cancellation commits first, payment never starts. If the payment claim commits first, cancellation returns HTTP 409. Historical `PAYMENT_REQUESTED` outbox events are not deleted. Delayed or duplicate payment messages for a cancelled order are acknowledged as no-ops and are not sent to the DLQ. Cancelled payments are not recovered, reconciled or charged later.

Automatic recovery still owns `RETRY_PENDING` items and expired processing leases. Manual retry is the controlled exception that can reopen a paid `FAILED` or `PARTIALLY_FAILED` order to `PROCESSING`. `OrderFinalizationService` then finalizes the order after workers finish.

Simulation rates must sum to 100. The processing lease must be longer than the provider timeout. Changing the simulation rates while unresolved payments exist may change simulated outcomes unless the hash mapping stays stable. The provider is a deterministic simulator, not a real payment gateway. A real provider must support durable idempotency keys and authoritative status inquiries.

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

Infrastructure ports bind to `127.0.0.1` by default. Sign in to the RabbitMQ management UI with `RABBITMQ_USER` and `RABBITMQ_PASSWORD` from `.env`. The infrastructure Compose file is [`deploy/infra/docker-compose.yml`](deploy/infra/docker-compose.yml) and reads credentials from the root `.env`.

PostgreSQL and RabbitMQ store their credentials in their volumes on first start. If you change those passwords later, update them inside the service before running `npm run infra:up`:

```bash
docker exec -it orderflow-postgres psql -U orderflow -c '\password orderflow'
docker exec orderflow-rabbitmq rabbitmqctl change_password orderflow '<new password>'
```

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
npm run monitoring:ps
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
- Split Docker deployment: set `MONITORING_MODE=docker` (the Compose fallback when unset). Prometheus uses [`deploy/monitoring/prometheus/prometheus.docker.yml`](deploy/monitoring/prometheus/prometheus.docker.yml), which scrapes `backend:9100` and the default `worker-*:9100` Compose services, including `worker-physical`. Restart Prometheus after changing `MONITORING_MODE`. Do not scrape the local and Docker files at the same time.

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

`$job` lists currently healthy OrderFlow scrape jobs, so a local `--all` or `--worker` process, optional standalone workers, and a split Docker deployment can use the same JSON. RabbitMQ monitoring uses only the default vhost `/`; test isolation uses run-scoped queue and exchange names. See [`docs/grafana-dashboards-report.md`](docs/grafana-dashboards-report.md).

| Variable | Default |
| --- | --- |
| `MONITORING_MODE` | `docker` in Compose when unset; `.env.example` and local `.env` set `local` |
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

## Load testing

Native k6 scenarios live in [`load-tests/`](load-tests/README.md). k6 is a standalone binary (not an npm dependency); install it separately, for example `brew install k6`. No application code, schema, or runtime dependency changes are required.

| npm script | Scenario |
| --- | --- |
| `npm run test:load:smoke` | 1-VU functional/contract smoke check |
| `npm run test:load:normal` | Mixed 50-VU load profile |
| `npm run test:load:stress` | Ramp to 200 VUs |
| `npm run test:load:spike` | Baseline 10 VUs with a 100-VU spike |
| `npm run test:load:idempotency` | 100 concurrent creates sharing one `Idempotency-Key` + conflict check |
| `npm run test:load:inventory` | 100 concurrent physical orders against stock `15` |
| `npm run test:load:e2e` | DIGITAL / SUBSCRIPTION / PHYSICAL / MIXED order lifecycle timings |

Arguments: `BASE_URL` (default `http://localhost:3000/api/v1`), optional `PHONE`/`PASSWORD` (otherwise a unique customer is signed up in setup), `VUS`, `DURATION`, and `MAX_VUS`. The current suite targets the shared API and shared resources (PostgreSQL `orderflow`, Redis DB `0`, RabbitMQ vhost `/`) and creates uniquely named test data; it never resets, truncates or flushes shared state. Run scenarios sequentially. High-concurrency profiles need temporarily raised rate limits in the target backend process (for example `ORDER_CREATE_RATE_LIMIT=10000`), and smoke stays below the default order-create limit. Thresholds, expected business-failure classification, read-only SQL invariant checks and limitations are documented in [`load-tests/README.md`](load-tests/README.md). Measured results, including earlier interrupted attempts and the archived isolated benchmark, are in [`docs/load-testing-report.md`](docs/load-testing-report.md); the archived isolated setup is historical because the current configuration fixes the RabbitMQ vhost to `/`.

```bash
# Against the running shared backend on port 3000
BASE_URL=http://localhost:3000/api/v1 npm run test:load:smoke
BASE_URL=http://localhost:3000/api/v1 npm run test:load:normal
```

## Project structure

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

## Reports and historical records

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
