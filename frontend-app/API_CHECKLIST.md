# OrderFlow frontend API checklist

The frontend talks only to HTTP APIs. It does not use Prisma or PostgreSQL.

## Available now

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/api/v1` | Service name, version, process mode |
| GET | `/api/v1/health` | Overall health and uptime |
| GET | `/api/v1/health/live` | Liveness |
| GET | `/api/v1/health/ready` | PostgreSQL, Redis, RabbitMQ readiness |

## Missing domain APIs

These controllers exist but currently expose no routes. The UI is ready for them. Paths below are the expected integration points based on controller prefixes and the Prisma schema. They are not live contracts.

| Method | Path | Purpose |
| --- | --- | --- |
| GET/POST/PATCH | `/api/v1/customers` | List, create, read, and update customers |
| GET/POST | `/api/v1/products` | List and create products |
| PATCH | `/api/v1/products/:id` | Edit or activate/deactivate a product |
| GET | `/api/v1/inventories` | Inventory levels |
| GET | `/api/v1/inventories/:id/reservations` | Inventory reservations |
| POST | `/api/v1/inventories/:id/adjust` | Inventory adjustment |
| GET/POST | `/api/v1/orders` | List and create orders. Create honors `Idempotency-Key`. |
| GET | `/api/v1/orders/:id` | Order detail, payment, items, fulfillment, events |
| POST | `/api/v1/orders/:id/retry` | Retry a failed order |
| POST | `/api/v1/orders/:id/items/:itemId/retry` | Retry a failed item |
| POST | `/api/v1/orders/:id/cancel` | Cancel an eligible order |
| GET | `/api/v1/payments` | Payments |
| GET | `/api/v1/shipments` | Shipments |
| GET | `/api/v1/subscriptions` | Subscriptions |
| GET | `/api/v1/subscriptions/:id` | Subscription activation history |
| GET | `/api/v1/digital` | Digital entitlements |
| GET | `/api/v1/order-events` | Event explorer |
| GET | `/api/v1/dashboard/overview` | Dashboard aggregates |
| GET | `/api/v1/metrics` | Queue, outbox, retry, and worker metrics |

Monetary fields must remain decimal strings. Do not serialize `BIGINT` as a JavaScript number.

Until these APIs exist, domain screens can run in the labeled development preview. Preview data is fictional and is not a backend result.
