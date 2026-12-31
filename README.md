<div align="center">

<img src="docs/assets/snapp-carfix-logo.png" alt="Snapp CarFix logo" width="460" />

# OrderFlow

**Distributed Order Processing System**

Built for the Snapp CarFix technical assignment

![Node.js](https://img.shields.io/badge/Node.js-22%2B-339933?logo=nodedotjs&logoColor=white)
![NestJS](https://img.shields.io/badge/NestJS-12-E0234E?logo=nestjs&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-6-3178C6?logo=typescript&logoColor=white)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL-18-4169E1?logo=postgresql&logoColor=white)
![Redis](https://img.shields.io/badge/Redis-8-DC382D?logo=redis&logoColor=white)
![RabbitMQ](https://img.shields.io/badge/RabbitMQ-4-FF6600?logo=rabbitmq&logoColor=white)

[Getting started](#getting-started) · [Process modes](#process-modes) · [Commands](#commands) · [Architecture](docs/architecture.md)

</div>

## Overview

OrderFlow is a NestJS modular monolith. One codebase, one entry point and one Docker image run as an HTTP API, as individual workers, or as both. CLI flags choose the role of each process.

The project currently provides process modes, validated configuration, database and messaging infrastructure, a transactional outbox publisher, an asynchronous payment worker with recovery and reconciliation, a shared fulfillment module, digital and subscription fulfillment workers, health checks, structured logging, Docker setup, and REST APIs for customers, products, orders, payments, digital entitlements and subscriptions. Successful payments create durable fulfillment outbox events. Digital and subscription items are fulfilled asynchronously. The physical fulfillment worker comes in a later phase.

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
| Observability | Pino, NestJS Observe (optional) |
| Tooling | Vitest, Oxlint, Docker Compose |

## Getting started

You need Node.js 22.12+ (see `.nvmrc`) and Docker with Docker Compose v2.

```bash
npm run install:all
npm run infra:init   # creates the Docker network, volumes and a .env with generated passwords
npm run infra:up     # starts PostgreSQL, Redis and RabbitMQ and waits until they are healthy
npm run dev:backend  # runs the API and implemented workers with an explicit --all flag
npm run dev:frontend # runs the dashboard on http://localhost:3001
```

| Endpoint | Purpose |
| --- | --- |
| `GET /api/v1` | Service name, version and current process mode |
| `GET /api/v1/health` | Overall health with uptime |
| `GET /api/v1/health/live` | Liveness, independent of external services |
| `GET /api/v1/health/ready` | Readiness of PostgreSQL, Redis and RabbitMQ |
| `POST /api/v1/auth/signup` | Create a customer account and return a JWT access token |
| `POST /api/v1/auth/login` | Log in and return a JWT access token |
| `GET /api/v1/auth/me` | Current authenticated customer. Requires `Authorization: Bearer <accessToken>`. |
| `POST/GET/PATCH /api/v1/customers` | Create, list, read and update customers. Requires a Bearer token. |
| `POST/GET/PATCH /api/v1/products` | Create, list, read and update products |
| `POST/GET /api/v1/orders` | Create and list orders. Create requires `Idempotency-Key` and is rate limited per client address. |
| `GET /api/v1/orders/:id` | Order details, payment, items, fulfillment and events |
| `GET /api/v1/payments` | Paginated persisted payment results |
| `GET /api/v1/digital-entitlements` | Paginated digital entitlements created by fulfillment |
| `GET /api/v1/digital-entitlements/:id` | Digital entitlement details |
| `GET /api/v1/subscriptions` | Paginated subscriptions created by fulfillment |
| `GET /api/v1/subscriptions/:id` | Subscription details with effective status and remaining validity |
| `GET /api/v1/subscriptions/:id/activations` | Immutable subscription activation history |
| [`http://localhost:3001/login`](http://localhost:3001/login) | Customer login |
| [`http://localhost:3001/signup`](http://localhost:3001/signup) | Customer signup |
| [`http://localhost:3001`](http://localhost:3001) | Persian RTL demonstration dashboard. Requires login. |
| [`/api/v1/docs-swagger`](http://localhost:3000/api/v1/docs-swagger) | Swagger UI |
| [`/api/v1/docs-scalar`](http://localhost:3000/api/v1/docs-scalar) | Scalar API reference |

A healthy `/health/ready` response looks like this. `/health` and `/health/ready` return `503` when a dependency is unavailable.

```json
{
  "status": "ok",
  "checks": { "postgres": "up", "redis": "up", "rabbitmq": "up" }
}
```

### Run everything in Docker

After `infra:init` and `infra:up`, start the API and each worker in its own container:

```bash
npm run app:up
```

## Process modes

| Flag | Role |
| --- | --- |
| `--all` | HTTP API and every implemented worker. Physical consumption stays disabled. |
| `--backend` | HTTP API only |
| `--worker-payment` | Payment worker |
| `--worker-digital` | Digital fulfillment worker |
| `--worker-subscription` | Subscription worker |
| `--worker-physical` | Physical fulfillment worker flag. No physical consumer is registered yet. |
| `--worker-outbox` | Outbox relay worker |
| `--worker-recovery` | Recovery worker |

A process-mode flag is required. Omitting flags does not start consumers. Worker-only modes do not start an HTTP server. Several worker flags can be combined. `--all` and `--backend` must be used alone, and unknown flags stop startup.

```bash
npm run dev:backend --backend
npm run dev:backend --worker-outbox
npm run dev:backend --worker-payment
npm run dev:backend --worker-digital
npm run dev:backend --worker-subscription
npm run dev:backend --worker-recovery
node backend/dist/main.js --worker-payment
node backend/dist/main.js --worker-digital
node backend/dist/main.js --worker-subscription
node backend/dist/main.js --worker-outbox --worker-recovery
```

## Commands

From the repository root:

| Command | Description |
| --- | --- |
| `npm run install:all` | Install backend and frontend dependencies and generate the Prisma client |
| `npm run infra:init` | Prepare network, volumes and `.env` (idempotent) |
| `npm run infra:up` / `infra:down` / `infra:status` | Manage infrastructure containers (data is kept) |
| `npm run dev:backend` | Start the backend in watch mode |
| `npm run dev:frontend` | Start the Next.js dashboard on port 3001 |
| `npm run dev:all` | Start the backend and frontend together |
| `npm run build` / `lint` / `test` / `test:e2e` | Build, lint and test the backend |
| `npm run db:seed` | Insert deterministic sample customers, products and inventory |
| `npm run build:frontend` | Production build of the dashboard |
| `npm run app:up` / `app:down` | Run the API, workers and frontend in containers |

Inside `backend/`:

| Command | Description |
| --- | --- |
| `npm run start:dev` | Watch mode. Requires an explicit process-mode flag. |
| `npm run start:dev:all` | Watch mode with `--all` for implemented workers |
| `npm run start:dev:backend` | Watch mode, API only |
| `npm run start:dev:worker-<name>` | Watch mode for one worker |
| `npm run start -- <flag>` | Run the compiled build |
| `npm run build` / `lint` / `typecheck` | Build and static checks |
| `npm run test` | Unit tests |
| `npm run test:e2e` | End-to-end tests (requires running infrastructure) |
| `npm run prisma:generate` | Generate the Prisma client |
| `npm run prisma:migrate` / `prisma:deploy` | Create or apply migrations |
| `npm run db:seed` | Insert idempotent development seed data |

After the infrastructure is up and migrations are applied:

```bash
npm run db:seed
```

Running the seed again does not duplicate customers or products and does not reset inventory counters.

## Configuration

All configuration lives in the root `.env` file. See [`.env.example`](.env.example) for every variable. Variables already set in the environment override the file, and the application refuses to start when required values are missing or invalid.

| Service | Default port |
| --- | --- |
| HTTP API | `3000` |
| PostgreSQL | `5432` |
| Redis | `6379` |
| RabbitMQ | `5672` |
| RabbitMQ management UI | [`15672`](http://localhost:15672) |

`POST /api/v1/orders` uses a Redis fixed-window limit (`ORDER_CREATE_RATE_LIMIT` requests per `ORDER_CREATE_RATE_LIMIT_WINDOW_MS`, default 30 per 60 seconds) keyed by the TCP client address. Unverified proxy headers such as `X-Forwarded-For` are ignored. The API returns HTTP 429 when the limit is exceeded. Rate limiting is not used for idempotency. If Redis is unavailable, the limiter fails open: order creation continues and PostgreSQL remains the source of idempotency.

## Authentication

This MVP adds customer authentication only. Signup and login issue a JWT access token. Send it as `Authorization: Bearer <accessToken>`. Health endpoints, signup, login, service metadata and local API docs stay public. Other HTTP APIs require a valid token.

`JWT_SECRET` must be at least 32 characters. `JWT_EXPIRES_IN` defaults to `24h`. Tokens use HS256. The payload contains only `sub` with the customer ID. Passwords are stored as Argon2id hashes on the existing `customers` table. Customers created by the original seed or customer APIs keep a null hash and cannot log in until a password is set by signup of a new account. Signup requires first name, last name, phone and password. Signup never attaches a password to an existing phone.

Login uses phone and password. Login and signup reuse the Redis fixed-window limiter (`AUTH_LOGIN_RATE_LIMIT`, `AUTH_SIGNUP_RATE_LIMIT`, `AUTH_RATE_LIMIT_WINDOW_MS`). Invalid login always returns the same `Invalid phone or password` message.

To create an optional demonstration customer, set both `DEMO_CUSTOMER_PHONE` and `DEMO_CUSTOMER_PASSWORD` in `.env`, then run `npm run db:seed`. Seed creates that customer only when the phone is unused. Repeated seed runs do not change an existing customer or password hash.

The dashboard stores the access token in `localStorage` under `orderflow_access_token`. Logout is client-side: it removes the token, clears cached dashboard data and returns to `/login`. Previously issued tokens stay valid until they expire. There is no logout API or token blacklist.

LocalStorage tokens are exposed to XSS. Authenticated customers share the same demonstration dashboard. This is not customer-level authorization and is not suitable for production customer data.

The payment consumer runs only in `--worker-payment` and `--all`. Payment recovery runs only in `--worker-recovery` and `--all`. The digital consumer runs only in `--worker-digital` and `--all`. The subscription consumer runs only in `--worker-subscription` and `--all`. Fulfillment recovery runs only in `--worker-recovery` and `--all` and recovers DIGITAL and SUBSCRIPTION items. PHYSICAL items stay pending, and `--all` does not start physical consumption. Backend-only mode does not consume fulfillment messages. A missing process-mode flag stops startup so watch restarts cannot silently attach a new consumer to a historical queue. The consumer acknowledges a RabbitMQ delivery only after a durable payment outcome, a confirmed retry or dead-letter transfer, or a PostgreSQL recovery state that owns the remaining work. Defaults:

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

The persisted order item `maxAttempts` is the business retry limit. `FULFILLMENT_MAX_ATTEMPTS` is applied only when new items are created. Transport retries use RabbitMQ and do not increment business attempts.

Simulation rates must sum to 100. The processing lease must be longer than the provider timeout. Changing the simulation rates while unresolved payments exist may change simulated outcomes unless the hash mapping stays stable. The provider is a deterministic simulator, not a real payment gateway. A real provider must support durable idempotency keys and authoritative status inquiries.

The outbox publisher runs only in `--worker-outbox` and `--all`. It claims pending rows in PostgreSQL, publishes payment and fulfillment events to RabbitMQ with publisher confirms, and marks the row `PUBLISHED` only after a positive confirm. Defaults:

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

[`deploy/.env.example`](deploy/.env.example) lists the variables the infrastructure uses. If you copy it to `deploy/.env`, `npm run infra:init` and `npm run infra:up` copy the shared credentials and ports from the root `.env` into it, so edit those values in the root `.env`.

Infrastructure ports bind to `127.0.0.1` by default. Sign in to the RabbitMQ management UI with `RABBITMQ_USER` and `RABBITMQ_PASSWORD` from `.env`.

PostgreSQL and RabbitMQ store their credentials in their volumes on first start. If you change those passwords later, update them inside the service before running `npm run infra:up`:

```bash
docker exec -it orderflow-postgres psql -U orderflow -c '\password orderflow'
docker exec orderflow-rabbitmq rabbitmqctl change_password orderflow '<new password>'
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
├── deploy/docker-compose.yml  # PostgreSQL, Redis, RabbitMQ
├── docs/                      # Architecture notes and assets
├── scripts/init-infra.sh
└── docker-compose.yml         # API and worker containers
```

Read the [architecture notes](docs/architecture.md) for details on process roles, payment processing, the transactional outbox, messaging, locking and graceful shutdown.
