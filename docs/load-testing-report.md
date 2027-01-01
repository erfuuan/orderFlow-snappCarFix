# OrderFlow Load Testing Report

## Phase 3 current run — 2027-01-01

**Verdict: PASS for the final, stable run of each of the seven existing scenarios.** Two earlier normal-load attempts failed during simultaneous restarts of the shared PostgreSQL, Redis, and RabbitMQ containers; those interrupted measurements are retained below. These local results are not a production capacity estimate. The benchmark recorded later in this document is a **previous run**, not part of this Phase 3 result.

### Setup and preflight

- Execution window: approximately 14:08–14:36 UTC (17:38–18:06 Tehran), plus backlog drain and verification. Host: Apple M4 (`Mac16,12`), 10 logical CPUs, 24 GB RAM, macOS 27.3; k6 v2.4.0, Node v22.22.3.
- Shared services: PostgreSQL `orderflow`, Redis DB `0`, RabbitMQ vhost `/`; existing `--all` backend process on port 3000 with its payment, digital, subscription, physical, outbox, and recovery workers. PostgreSQL, Redis, RabbitMQ, Prometheus, and Grafana passed health checks. Prometheus scraped the backend metrics endpoint; Grafana's health API reported its database healthy.
- Before worker startup, main RabbitMQ queues held 2 ready messages and the outbox held 16 `PENDING` plus 1 `PROCESSING` event. Workers drained those before k6. Existing dead-letter messages remained in place. No queue was purged and no shared data was cleared.
- Only the load-test process environment raised `ORDER_CREATE_RATE_LIMIT` to `10000` and `AUTH_LOGIN_RATE_LIMIT` / `AUTH_SIGNUP_RATE_LIMIT` to `500` per configured window. Rate limiting remained enabled; no HTTP 429 was observed. No tracked configuration was changed. The process was stopped and its temporary Prometheus target removed after verification.
- Defaults were used for all scenario workloads and thresholds: smoke 1 iteration; normal 50 VUs for 1m ramp + 2m hold + 1m ramp-down; stress 10→50→100→150→200 VUs over 6m; spike 10→100 VUs over 2m; idempotency and inventory 100-way bursts; E2E 4 orders. Shared HTTP thresholds were p95 < 500 ms and p99 < 1000 ms, with unexpected error rate < 1%; scenario-specific assertions remained unchanged.

### Current measured results

HTTP latency columns are milliseconds. Throughput is requests per second. Outbox drain is from the last order creation to the last scoped outbox publication, measured by SQL after each run. Expected simulator declines and the idempotency conflict are excluded from *unexpected* errors by the existing scenarios.

| Scenario | Requests | RPS | HTTP p50 / p95 / p99 | Unexpected errors | Order acceptance p95 | Completion p95 | Outbox drain | Result |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| Smoke | 12 | 10.11 | 4.22 / 22.28 / 29.12 | 0% | n/a | n/a | 1.72 s | PASS; 9/9 checks |
| Normal, final stable run | 16,900 | 70.25 | 14.30 / 112.18 / 233.46 | 0% | 116 ms | n/a | 3.83 s | PASS |
| Stress | 64,853 | 179.87 | 64.81 / 294.49 / 503.59 | 0% | 280 ms | n/a | 169.15 s | PASS |
| Spike | 11,562 | 95.93 | 21.23 / 98.53 / 130.28 | 0% | 96 ms | n/a | 19.93 s | PASS |
| Idempotency | 108 | 20.88 | 118.88 / 165.91 / 168.20 | 0% | n/a | n/a | 1.59 s | PASS; 1 create, 99 replays, 1 expected conflict |
| Inventory concurrency | 206 | 12.36 | 15.85 / 219.94 / 226.97 | 0% | 224.15 ms | 1,954 ms | 15.50 s | PASS; 100 orders, 0 consistency violations |
| End-to-end | 19 | 8.95 | 13.46 / 25.84 / 40.25 | 0% | 17.85 ms | 1,920 ms | 1.88 s | PASS; 4 orders, 0 violations |

The two **interrupted** normal-load attempts did not pass their unexpected-error threshold: 202/17,501 iterations (1.15%) and 374/17,443 (2.14%). Both saw HTTP 500/503 responses as PostgreSQL, Redis, and RabbitMQ acquired simultaneous new start times (14:09:07 and 14:13:53 UTC); the backend logged Redis connection failures at the first restart. The cause of those infrastructure restarts was not established. Both attempts later settled with no duplicate payments or unresolved orders. They are not used as stable throughput results.

### Resources, queues, and bottlenecks

| Metric during workload | Normal final | Stress | Spike |
| --- | ---: | ---: | ---: |
| Peak outbox `PENDING`, Prometheus samples | 41 | 9,331 | 455 |
| Peak PostgreSQL pool active / waiting | 10 / 45 | 10 / 191 | 6 / 0 |
| Peak backend CPU rate, cores | 0.77 | 1.18 | 0.81 |
| Peak backend RSS | 509 MB | 566 MB | 553 MB |
| Peak ready messages across main RabbitMQ queues | 10 | 3 | 5 |
| Consumer deliveries, estimated from Prometheus counter increase | ~11,208 (46.7/s) | ~23,572 (65.5/s) | ~7,933 (66.1/s) |
| Mean outbox publication lag from histogram counter increase | ~0.26 s | ~16.83 s | ~2.21 s |

Prometheus counter increases are sampled estimates, so they may be fractional before rounding. A direct stress sample found 5,005 pending events, 42.8 s oldest pending age, 10 active pool connections, and 200 waiting requests; the outbox reached roughly 9,300 pending events by k6 exit. Main queues and outbox were verified drained before each subsequent scenario. The sustained 200-VU workload saturated the 10-connection pool and outpaced outbox publishing; this is the confirmed local bottleneck. Minimal changes to consider after approval are tuning outbox publishing capacity and database pool sizing, then remeasuring. No application code was changed in this phase.

During the stress window, Prometheus estimated about 605 payment reconciliations, 332 stale pending-payment recoveries, and 24 pending-fulfillment recoveries; no expired-lease increment was observed. Scoped SQL found 57 additional fulfillment request outbox events for already-requested items during stress drain (29 digital, 12 physical, 16 subscription). There were **zero duplicate fulfillment effects**. Preventing redundant pending-recovery publication is a possible small follow-up fix, subject to separate approval.

### Business correctness, read-only SQL

| Scenario | Orders | Terminal outcome | Open orders | Duplicate idempotency keys / payments | Unpublished scoped outbox |
| --- | ---: | --- | ---: | ---: | ---: |
| Smoke | 1 | 1 completed | 0 | 0 / 0 | 0 |
| Normal final | 5,093 | 4,226 completed; 867 payment failed | 0 | 0 / 0 | 0 |
| Stress | 19,358 | 15,939 completed; 3,419 payment failed | 0 | 0 / 0 | 0 |
| Spike | 3,503 | 2,870 completed; 633 payment failed | 0 | 0 / 0 | 0 |
| Idempotency | 1 | 1 completed; exactly one payment and one order | 0 | 0 / 0 | 0 |
| Inventory | 100 | 15 completed; 71 paid but failed for insufficient stock; 14 payment failed | 0 | 0 / 0 | 0 |
| E2E | 4 | 3 completed; 1 payment failed | 0 | 0 / 0 | 0 |

Inventory burst stock was 15: 15 confirmed reservation units, `available=0`, `reserved=0`, and no negative stock. The normal, stress, and spike physical products each started with 1,000,000 units; `available + reserved + confirmed` remained exactly 1,000,000 for each (confirmed 1,496 / 5,659 / 948 respectively). The reviewed run records had zero invalid completed-order/payment-status pairs and zero duplicate shipments, digital entitlements, or subscription activations. Payment declines, timeout reconciliation, and the inventory run's insufficient-stock failures are expected simulator/business outcomes, not HTTP test failures. At final verification, all main queues and outbox work were drained; pre-existing dead-letter messages were preserved.

### Scope and limitations

These measurements share one laptop, Docker Desktop, k6, and a single `--all` backend process. The split-container deployment was not benchmarked. Prometheus samples can miss brief queue or pool peaks. One broad read-only SQL aggregation was stopped during the final normal run after proving expensive; that run still met every threshold, but its latency may include this measurement interference. No capacity claim should be extrapolated to production. Application changes, threshold changes, queue purges, Redis flushes, table truncation, and volume deletion were not performed.

## Previous benchmark — archived results

> **Archived historical benchmark (31 December 2026–1 January 2027).** This section preserves the measured results and environment of an earlier run made before the Phase 3 shared-resource verification above. That run used dedicated resources (`orderflow_load`, Redis DB `2`, vhost `orderflow-load`, port `3100`, `METRICS_PORT=9110`) as described in sections 2, 4, 6 and 7 below. It is historical evidence, not the current test procedure: current `backend/src/config/configuration.ts` hardcodes RabbitMQ vhost `/`, so the old `RABBITMQ_VHOST=orderflow-load` setting cannot isolate a current run. Current k6 usage targets the shared `orderflow` database, Redis DB `0`, vhost `/` and API port `3000` with unique run-scoped data, and is documented in the Phase 3 current run above and [`../load-tests/README.md`](../load-tests/README.md). Numbers and failures below are preserved unchanged.

Date: 2027-01-01 (execution window 2026-12-31 22:13–22:36 UTC / 2027-01-01 01:43–02:06 local, UTC+03:30)
Status: **All 7 scenarios executed sequentially; all thresholds passed; database invariants verified read-only (archived run).**

This archived report contains only measured results from actual runs. Thresholds were not edited, relaxed, or skipped after execution.

## 1. Implementation summary

Native k6 suite under `load-tests/` using only k6 APIs (no npm k6 dependency, no new application dependencies, no schema/migration/business-logic changes, no new application environment variables):

| File | Purpose |
| --- | --- |
| `load-tests/config.js` | `BASE_URL`, optional `PHONE`/`PASSWORD`, shared HTTP thresholds (`p95<500ms`, `p99<1000ms`), env argument parsing (`VUS`, `DURATION`, `MAX_VUS`) |
| `load-tests/helpers/auth.js` | Setup-time login or unique signup; token reused by all VUs; optional credentials must be supplied as a pair |
| `load-tests/helpers/orders.js` | Product/catalog creation, order create/get/list helpers, mixed workload generator, response classification, terminal status helpers |
| `load-tests/scenarios/smoke.js` | Functional/contract smoke |
| `load-tests/scenarios/load.js` | 50-VU mixed load profile |
| `load-tests/scenarios/stress.js` | Ramp to 200 VUs |
| `load-tests/scenarios/spike.js` | 10 -> 100 VU spike and recovery |
| `load-tests/scenarios/idempotency.js` | 100-way same-key concurrent create + replay/conflict verification |
| `load-tests/scenarios/inventory-concurrency.js` | 100-way physical order burst against stock 15 + invariant verification |
| `load-tests/scenarios/end-to-end.js` | DIGITAL / SUBSCRIPTION / PHYSICAL / MIXED lifecycle timing and outcomes |
| `load-tests/README.md` | Setup, thresholds, workload, SQL checks and limitations (current README documents shared-resource usage; archived isolation is retained in this report) |

Root additions: `test:load:smoke`, `test:load:normal`, `test:load:stress`, `test:load:spike`, `test:load:idempotency`, `test:load:inventory`, `test:load:e2e` scripts in `package.json`, a concise Load testing section in `README.md`, and generated-artifact ignores in `.gitignore` (`load-tests/results/`). Load tests are outside the `backend/` and `frontend-app/` Docker build contexts, so they are not copied into application images.

## 2. Environment and isolation (archived run)

| Item | Measured / configured value |
| --- | --- |
| Host | Apple M4, 10 logical CPUs, 24 GB RAM (`25769803776` bytes), macOS 27.3 (26C62, arm64) |
| Runner | k6 v2.4.0 (`go1.27.4`, darwin/arm64); installed via Homebrew |
| Backend runtime | Node v22.18.0, npm 11.20.0; existing `backend/dist` build started with `npm run start --prefix backend -- --all` from the pre-existing working tree at repository HEAD `e601aca` (uncommitted changes preserved) |
| Infrastructure containers | PostgreSQL 16-alpine, Redis 7.4-alpine, RabbitMQ 4-management-alpine, Prometheus v3.17.0, Grafana 13.4.1, Jaeger 2.20.0, OTel collector 0.167.0 (all healthy) |
| Isolated PostgreSQL database | Dedicated `orderflow_load` created and all committed migrations applied with `POSTGRES_DB=orderflow_load npm run prisma:deploy --prefix backend` |
| Isolated Redis | Logical DB `2` (development uses `0`) |
| Isolated RabbitMQ vhost | Dedicated `orderflow-load` with permissions for the configured user (development uses `/`) |
| Isolated backend | Single process `node ... dist/main.js --all` on `PORT=3100`, `NODE_ENV=test`, `METRICS_PORT=9110` (existing `backend/dist` build) |
| Rate limits on isolated process only | `ORDER_CREATE_RATE_LIMIT=10000`, `AUTH_LOGIN_RATE_LIMIT=500`, `AUTH_SIGNUP_RATE_LIMIT=500` (production/repo defaults remain `30`, `10`, `5` per 60 s) |
| Other inherited `.env` settings | `POSTGRES_POOL_MAX=10`; payment simulator 80% success / 15% failure / 5% timeout; reconciliation base delay 10 s, max attempts 5; outbox cron every second, batch 100, publish concurrency 10 |
| Safety | No seed-data calls, no `clearExistingData`, no DB reset/truncate, no volume deletion, no queue purge, no Redis flush, no credential changes, no app code changes; all data created through public APIs |

Isolation rationale (archived run): a dedicated database/vhost/Redis DB avoided touching the shared development data (`orderflow`, Redis `0`, vhost `/`) and avoided interfering with the `orderflow_e2e` fixtures that existed at that time. Each scenario creates unique run-scoped products and customer; runs were executed sequentially with no concurrent k6 scenario and with async queues drained between capacity runs.

## 3. Results overview

All seven scenarios exited with code 0 and every configured threshold passed (`✓`).

| Scenario | Duration | Requests | Iterations | Throughput | HTTP p95 | HTTP p99 | HTTP max | Unexpected error rate | 429s | Scenario result |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Smoke | 30.9 s | 212 | 26 | 6.85 req/s | 31.71 ms | 38.84 ms | 57.07 ms | 0.00% | 0 | 234/234 checks (100%) |
| Load (`normal`) | 4 m 00.4 s | 17,328 | 17,323 | 72.07 req/s | 57.10 ms | 83.69 ms | 133.72 ms | 0.00% | 0 | Order acceptance p95 63 ms |
| Stress | 6 m 00.3 s | 61,000 | 60,995 | 169.30 req/s | 391.30 ms | 688.04 ms | 1,650.45 ms | 0.00% | 0 | Order acceptance p95 366.3 ms; async backlog observed |
| Spike | 2 m 00.6 s | 10,919 | 10,914 | 90.55 req/s | 180.51 ms | 436.04 ms | 828.93 ms | 0.00% | 0 | Order acceptance p95 177.24 ms |
| Idempotency | 5.1 s (burst 0.2 s) | 108 | 101 | 21.18 req/s | 155.69 ms | 157.95 ms | 158.22 ms | 0.00% | 0 | 1x201 + 99x200; 0 violations |
| Inventory concurrency | 19.7 s | 207 | 101 | 10.49 req/s | 305.08 ms | 319.62 ms | 322.74 ms | 0.00% | 0 | 15 completed, 67 insufficient, 18 payment failed, 0 violations |
| End-to-end | 2.1 s | 19 | 4 | 8.85 req/s | 31.17 ms | 34.25 ms | 35.03 ms | 0.00% | 0 | 3 completed, 1 expected payment failure, 0 unresolved, 0 violations |

### Threshold matrix

| Scenario | Threshold | Measured | Result |
| --- | --- | --- | --- |
| All | `http_req_duration` p(95) < 500 ms | Smoke 31.71; Load 57.10; Stress 391.30; Spike 180.51; Idempotency 155.69; Inventory 305.08; E2E 31.17 ms | PASS (all 7) |
| All | `http_req_duration` p(99) < 1000 ms | Smoke 38.84; Load 83.69; Stress 688.04; Spike 436.04; Idempotency 157.95; Inventory 319.62; E2E 34.25 ms | PASS (all 7) |
| All | `unexpected_error_rate` < 1% | 0.00% in all 7 scenarios | PASS (all 7) |
| Smoke | `checks` > 99% | 100.00% (234/234) | PASS |
| Load / Stress / Spike | `order_acceptance_ms` p(95) < 500 ms | 63.00 / 366.29 / 177.24 ms | PASS (all 3) |
| Idempotency | `idempotency_created` == 1 | 1 | PASS |
| Idempotency | `idempotency_replays` == 99 | 99 | PASS |
| Idempotency | `idempotency_rate_limited` == 0 | 0 | PASS |
| Idempotency | `idempotency_violations` == 0 | 0 | PASS |
| Inventory | `inventory_orders_created` == 100 | 100 | PASS |
| Inventory | `inventory_rate_limited` == 0 | 0 | PASS |
| Inventory | `inventory_consistency_violations` == 0 | 0 | PASS |
| Inventory | `inventory_unresolved_orders` == 0 | 0 | PASS |
| Inventory | `order_acceptance_ms` p(95) < 500 ms | 316.39 ms | PASS |
| E2E | `e2e_orders_created` == 4 | 4 | PASS |
| E2E | `e2e_order_violations` == 0 | 0 | PASS |
| E2E | `e2e_orders_unresolved` == 0 | 0 | PASS |
| E2E | `order_acceptance_ms` p(95) < 500 ms | 20.85 ms | PASS |
| E2E | `order_completion_ms` p(95) < 60,000 ms | 1,863.75 ms | PASS |

## 4. Scenario details and database verification

Every invariant check below was executed with read-only `SELECT` queries through `docker exec orderflow-postgres psql -U "$POSTGRES_USER" -d orderflow_load`. k6 identifiers came from setup console context and summary `setup_data`; query patterns are documented in `load-tests/README.md`.

### 4.1 Smoke

- 1 VU, 26 iterations, 212 requests, 234/234 assertions passed.
- Per-iteration checks covered API metadata, `/health/live`, `/health/ready` (Postgres/Redis/RabbitMQ all `up`), `/auth/me`, product list/detail structure, order creation response (`201`, `PENDING`, `totalAmount` match), and order detail (single item, payment, `ORDER_CREATED` event).
- HTTP latency: avg 10.52 ms, p95 31.71 ms, p99 38.84 ms, max 57.07 ms; unexpected errors 0/208.
- Database verification of the smoke customer's 26 orders: 21 `COMPLETED` / payment `SUCCEEDED`, 5 `FAILED` / payment `FAILED`, 0 open orders; 0 non-published outbox events; 0 duplicate payment outbox events. Payment failures are expected deterministic simulator outcomes, not test failures.

### 4.2 Load (`test:load:normal`)

- 50 VUs: 1 min ramp, 2 min hold, 1 min ramp down. 17,323 iterations / 17,328 HTTP requests; 72.07 req/s.
- HTTP latency: avg 19.85 ms, median 13.58 ms, p90 44.48 ms, p95 57.10 ms, p99 83.69 ms, max 133.72 ms.
- Order creation (`order_acceptance_ms`): avg 26.24 ms, median 21 ms, max 125 ms, p95 63 ms.
- Zero unexpected errors, zero HTTP failures, zero 429s.
- Application metrics at scenario end: 5,194 orders created; route counts: POST `/orders` 5,194; GET `/orders/:id` 5,205; GET `/orders` 3,412; GET `/products` 1,269; GET `/products/:id` 540; GET `/inventories` 840; GET `/payments` 864.
- Settled database state for the load run (`run-myc4m2t2-1kdvs2g`):
  - 5,194 orders: 4,237 `COMPLETED` (payment `SUCCEEDED`) and 957 `FAILED` (payment `FAILED`); all items for completed orders `COMPLETED`, all items for payment-failed orders `CANCELLED`; 0 open orders.
  - Physical inventory: initial 1,000,000; confirmed reservations 1,520 units; `available_quantity=998,480`, `reserved_quantity=0` (exact `1,000,000 - 1,520`); no non-confirmed reservations.
  - All run outbox events `PUBLISHED`; 0 duplicate payment/item outbox event groups; 0 duplicate payments per order; 0 duplicate customer/idempotency keys; 0 negative inventory rows.
  - Outbox drain after last order created: 10.36 s.
- Expected failure classification: 18.4% ended `FAILED` from the deterministic payment simulator (declines and reconciled timeouts). No failure was classified as an unexpected HTTP error.

### 4.3 Stress

- 200 VUs peak: 10 -> 50 -> 100 -> 150 -> 200 with holds (~6 min). 60,995 iterations / 61,000 HTTP requests; 169.30 req/s.
- HTTP latency: avg 135.26 ms, median 95.04 ms, p90 300.15 ms, p95 391.30 ms, p99 688.04 ms, max 1,650.45 ms.
- Order creation: avg 139.31 ms, median 102 ms, max 1,505 ms, p95 366.30 ms.
- Zero unexpected errors, zero HTTP failures, zero 429s. All HTTP thresholds passed.
- App metrics snapshot immediately at scenario end:
  - 18,356 orders created; final SQL verification counts 18,356 payment `PAYMENT_REQUESTED` outbox events (one per order).
  - Outbox gauge: `PENDING=9,219`, `PROCESSING=10`, `oldest_pending_age_seconds=86.34`; `orderflow_outbox_publication_lag_seconds` average 19.57 s (sum 418,491 s / 21,378 claims); 21,378 outbox claims during the 6-minute run (~59.4/s average).
  - Recovery metrics at snapshot: payment reconciled 542, payment pending recovered 514, fulfillment pending recovered 28.
- Settled database state for the stress run (`run-myc4s7sc-10xjy53`), checked after backlog drain:
  - 18,356 orders: 15,168 `COMPLETED` / payment `SUCCEEDED`; 3,188 `FAILED` / payment `FAILED`; 19,692 completed items and 4,166 cancelled items; 0 open orders.
  - Physical inventory: confirmed reservations 5,310 units; `available_quantity=994,690`, `reserved_quantity=0` (exact `1,000,000 - 5,310`); 0 stuck `RESERVED` reservations; 0 negative inventory rows.
  - 0 non-published outbox events at final check; 0 duplicate payment outbox groups; 0 duplicate shipments; 0 duplicate entitlements/activations; 0 duplicate payments per order.
  - Queue drain: 170.07 s after the last order was created (last order 22:29:58 UTC, last outbox publish 22:32:48 UTC); total settle span from first order 529.58 s.
- **Observation (duplicate recovery events):** the run produced 19,787 item fulfillment outbox events for 19,692 items = **95 extra events** (each duplicate group had exactly 2 events): 42 `DIGITAL_FULFILLMENT_REQUESTED`, 28 `PHYSICAL_FULFILLMENT_REQUESTED`, 25 `SUBSCRIPTION_FULFILLMENT_REQUESTED`. Measured timing for the 95 duplicate groups: the second event was created 65.56–186.54 s after the order item was created, 0.00–0.37 s after the original event had been published, and 45.67–97.05 s after payment succeeded. Cause: fulfillment pending-recovery has a 60 s grace period on the item's `updated_at` and checks only outbox events still `PENDING`/`PROCESSING`. When the original event was already `PUBLISHED` while the item was still `PENDING` behind the backlog, recovery saw no unpublished event and emitted a second request. All 95 extra events were also published. Consumers remained idempotent: no duplicate shipments, inventory reservations, entitlements or subscription activations were created (verified by SQL). This is reported as an operational inefficiency/extra queue traffic, not a business-invariant violation.

### 4.4 Spike

- Baseline 10 VUs, 10 s ramp to 100 VUs, 45 s peak hold, 10 s ramp down, 35 s recovery. 10,914 iterations / 10,919 HTTP requests; 90.55 req/s.
- HTTP latency: avg 66.07 ms, median 49.68 ms, p90 137.01 ms, p95 180.51 ms, p99 436.04 ms, max 828.93 ms; order acceptance p95 177.24 ms, avg 71.24 ms, max 751 ms.
- Zero unexpected errors, zero failures, zero 429s. All thresholds passed.
- App metrics snapshot immediately at scenario end: 3,297 orders created; outbox `PENDING=13`, `PROCESSING=0`, `FAILED=0`, `oldest_pending_age_seconds=1.012`; pool connections 10, active 0, waiting 0 after the burst (no sustained backlog).
- Settled database state for the spike run (`run-myc554er-1ppwtuj`):
  - 3,297 orders: 2,702 `COMPLETED` / payment `SUCCEEDED`; 595 `FAILED` / payment `FAILED`; 3,524 completed items and 761 cancelled items; 0 open orders.
  - Physical inventory: 974 confirmed units; `available_quantity=999,026`, `reserved_quantity=0` (exact `1,000,000 - 974`); 0 stuck reservations.
  - 0 duplicate fulfillment outbox events; 0 non-published outbox events at final check; 0 duplicate shipments.
  - Outbox drain after last order created: 20.37 s (includes tail payment processing/timeout reconciliation); total settle span 140.26 s from first order.
- The spike recovered to baseline latency without sustained queue growth, unlike sustained 200-VU stress.

### 4.5 Idempotency

- 100 concurrent VUs (`per-vu-iterations`, 1 iteration each) posted the identical payload with one `Idempotency-Key`; verify VU started at 5 s.
- Burst result: exactly **1 HTTP 201** created and **99 HTTP 200** replays; 0 HTTP 429; 0 HTTP 4xx/5xx otherwise; `idempotency_violations=0`.
- HTTP latency under the 100-way burst: avg 99.07 ms, median 101.98 ms, p95 155.69 ms, p99 157.95 ms, max 158.22 ms; all 100 burst responses passed the payload checks (order ID present, matching customer and amount), and the customer order list confirmed a single order ID total.
- Verify checks (106/106 overall assertions passed): customer order list total 1; order detail has 1 item, 1 payment, 1 `ORDER_CREATED` event and reached `COMPLETED` within the poll bound; same key with a different product payload returned **HTTP 409**; order count remained 1 after conflict.
- Database verification for the run (`idem-myc4fh7n-1ergjxa`): 1 order (`COMPLETED`), 1 `ORDER_CREATED` event, 1 order item, 1 payment (`SUCCEEDED`, `attempts=1`, `reconciliation_attempts=0`), 1 `PAYMENT_REQUESTED` outbox event; 0 duplicate event groups.

### 4.6 Inventory concurrency

- Dedicated `PHYSICAL` product with `initialInventoryQuantity=15`; 100 concurrent VUs created quantity-1 orders with unique idempotency keys (all 100 returned HTTP 201; `inventory_orders_created=100`, 0 rate-limited). Verify VU started at 10 s and observed all 100 orders terminal 9.077 s after it started (scenario total 19.7 s).
- HTTP latency: avg 105.27 ms, median 19.45 ms, p90 282.00 ms, p95 305.08 ms, p99 319.62 ms, max 322.74 ms; order acceptance avg 214.36 ms, p95 316.39 ms, max 329 ms.
- Outcomes (from k6 verify and matching SQL): 100 orders persisted; **82 payments succeeded**; of those **15 completed** (exactly equal to stock) and **67 failed with `INSUFFICIENT_INVENTORY`**; **18 payment failures** (16 `simulated payment declined` + 2 `simulated payment declined after timeout`), all with items `CANCELLED`; 0 partial failures; 0 other terminal states; 0 unresolved.
- Inventory invariant checks:
  - API inventory at verify: `availableQuantity=0`, `reservedQuantity=0`.
  - SQL inventory row: `available_quantity=0`, `reserved_quantity=0`, non-negative.
  - Reservations: exactly 15 `CONFIRMED` reservations totaling 15 units; 0 `RESERVED`/`RELEASED` leftovers.
  - Shipments: 15 shipments with 15 distinct tracking codes; 0 duplicates.
  - Outbox: 100 `PAYMENT_REQUESTED` events `PUBLISHED` (one per order) and 82 item fulfillment events `PUBLISHED` (one per paid order); 0 duplicate outbox groups.
  - Paid-order arithmetic: `paidSucceeded (82) = completed (15) + insufficient (67) = min(82,15) + max(0,82-15)`; `inventory_consistency_violations=0`, `inventory_unresolved_orders=0`.
- Order completion timing for this run: avg 1.75 s, median 1.14 s, p90 1.21 s, p95 1.95 s, max 17.0 s (tail is simulated timeout reconciliation); all thresholds passed.

### 4.7 End-to-end

- 4 VUs created one order each: DIGITAL, SUBSCRIPTION, PHYSICAL (stock 1,000), MIXED (DIGITAL + SUBSCRIPTION + PHYSICAL); each polled its own order every 1 s up to 90 s.
- Outcomes: **3 `COMPLETED`** (DIGITAL, SUBSCRIPTION, MIXED) and **1 `FAILED`** (PHYSICAL) caused by an expected simulated payment decline (payment `FAILED`, item `CANCELLED`). Completion success rate 75% (3/4), partial failure rate 0% (0/4), unresolved rate 0% (0/4); `e2e_order_violations=0`.
- Latencies:
  - Order acceptance (`order_acceptance_ms`): avg 19 ms, max 21 ms, p95 20.85 ms.
  - Payment processing (`payment_processing_ms`): avg 803 ms, min 801 ms, max 806 ms, p95 805.55 ms.
  - End-to-end order completion (`order_completion_ms`): avg 1,589 ms, min 822 ms (the failed payment), median 1,832.5 ms, max 1,869 ms, p95 1,863.75 ms.
  - HTTP: avg 19.92 ms, p95 31.17 ms, p99 34.25 ms, max 35.03 ms; 8/8 assertions passed.
- Database verification for `e2e-myc4lfna-1i91ybp`:
  - 4 orders (3 `COMPLETED`/`SUCCEEDED`, 1 `FAILED`/`FAILED`); item types of all four orders match the requested DIGITAL / SUBSCRIPTION / PHYSICAL / MIXED order types.
  - Fulfillment artifacts: 1 shipment, 2 digital entitlements, 2 subscription activations for completed orders; 0 duplicate artifacts.
  - Outbox: 9 events (4 `PAYMENT_REQUESTED`, 2 `DIGITAL_FULFILLMENT_REQUESTED`, 2 `SUBSCRIPTION_FULFILLMENT_REQUESTED`, 1 `PHYSICAL_FULFILLMENT_REQUESTED`), all `PUBLISHED`, 0 duplicate groups, 0 undrained events.
  - Queue drain after last order created: 1.81 s; 0 undrained outbox events.
- No timeout payment occurred in this 4-order sample (`paymentAttempts=1`, `reconciliationAttempts=0`, only simulated declines), so timeout reconciliation latency was not exercised here. It was exercised in the inventory run (2 timeout-declined payments, max order completion 17 s), and reconciliation metrics recorded 287/542/169 reconciled payments in the load/stress/spike runs respectively.

### 4.8 Cross-scenario invariant summary

| Check | Smoke | Load | Stress | Spike | Idempotency | Inventory | E2E |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Run orders verified | 26 | 5,194 | 18,356 | 3,297 | 1 | 100 | 4 |
| Open orders at final check | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| Negative inventory rows | 0 | 0 | 0 | 0 | n/a | 0 | 0 |
| Stuck `RESERVED` reservations | 0 | 0 | 0 | 0 | n/a | 0 | 0 |
| Duplicate shipments per order item | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| Duplicate payments per order | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| Duplicate payment outbox event groups | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| Duplicate item outbox event groups | 0 | 0 | **95 extra recovery events** | 0 | 0 | 0 | 0 |
| Non-published outbox events | 0 | 0 | 0 | 0 | 0 | 0 | 0 |

`n/a` for Idempotency means the scenario creates only DIGITAL products, so it has no inventory or reservation rows.

## 5. Observed bottlenecks and findings

1. **Transactional outbox publisher is the main scaling bottleneck at 200 VUs (sustained stress).** At roughly 51 order creations/s (18,356 orders in 360 s) and multi-event fan-out (payment request + 1–3 fulfillment events per paid order), the single-process outbox publisher (cron every 1 s, batch 100, publish concurrency 10) fell behind. At scenario end: 9,219 events `PENDING`, 10 `PROCESSING`, oldest pending age 86.34 s, average publication lag 19.57 s. The backlog took 170.07 s to drain after the last order was created. The single-process `--all` architecture shares one Prisma pool (`POSTGRES_POOL_MAX=10`) across HTTP, payment, fulfillment and outbox work; during drain sampling the pool showed 10 active connections and up to 16 waiting requests. HTTP latency thresholds still passed (p95 391 ms, p99 688 ms), but asynchronous completion and queue drain degraded significantly.
2. **Fulfillment pending-recovery emits duplicate request events when `PENDING` items age past the 60 s grace period in an outbox backlog.** Under stress, 95 of 19,692 paid items received a second fulfillment request event after their original event had been published but the item was still `PENDING` (recovery checks for `PENDING`/`PROCESSING` outbox events only). Consumers handled duplicates idempotently (0 duplicate shipments, reservations, entitlements or activations), but this adds queue and database load precisely when the system is already saturated. This did not occur in smoke, load, spike, inventory, idempotency or E2E runs where outbox and queue kept up.
3. **Tail latency grows with concurrency.** Order acceptance p95 went from 63 ms at 50 VUs (load) to 366 ms at 200 VUs (stress); overall HTTP p99 went from 83.69 ms to 688.04 ms. The spike recovered quickly (p95 180.51 ms, immediate outbox pending 13, oldest 1.01 s) because its short 45 s peak did not create a sustained outbox backlog.
4. **Asynchronous timeout reconciliation adds multi-second tails.** Simulated 5% timeouts are reconciled on a 10 s base delay; inventory completion max was 17.0 s (p95 1.95 s), and spike tail settlement extended ~20 s after the last order. This is expected business behavior of the simulator/worker schedule, not an HTTP failure.
5. **Rate-limit configuration matters for capacity tests.** With production defaults (`ORDER_CREATE_RATE_LIMIT=30` per 60 s per IP, auth 10/5 per minute), the 50–200 VU profiles would trigger HTTP 429 on order creation and the 100-way bursts would be throttled. The isolated instance raised limits only in its process environment; any HTTP 429 count was zero in every executed scenario. Throttling is exposed rather than hidden: load/stress/spike/e2e record 429s in `rate_limited_responses` separately from unexpected errors and must be reviewed in results; smoke treats any non-2xx including 429 as an unexpected failure; idempotency and inventory have explicit zero-rate-limit thresholds and fail if throttled.

## 6. Limitations

- Single host: k6, backend process, Docker containers (PostgreSQL, Redis, RabbitMQ, monitoring) and workloads shared one Apple M4 / 24 GB machine; throughput numbers are not production capacity estimates.
- Single-process `--all` mode: API, workers and outbox publisher share one Node process and one 10-connection Prisma pool. The split Docker deployment (`deploy/apps`) uses separate backend containers (`context: ../../backend`) and may behave differently.
- The payment provider is the deterministic simulator (`pay_<orderId>` hashing); outcomes are not independent random draws, and no real payments were attempted.
- k6 has no PostgreSQL client. All DB invariant checks were performed externally with read-only SQL after runs; queue/outbox drain times were derived from `outbox_events.published_at` and `/metrics`, not enforced inside k6 thresholds. Consequently, the inventory/idempotency scenarios verify invariants via HTTP inside k6 and rely on the documented SQL queries for final database proof.
- In the archived run, Prometheus in local monitoring mode scraped port `9100` (development backend), not the isolated port `9110`; isolated application metrics were collected directly with `curl http://localhost:9110/metrics`, and Grafana dashboards were not repointed for that test. Current local Prometheus discovers processes through dynamic file-SD targets under `deploy/monitoring/prometheus/targets/`; the Phase 3 current run above used the shared backend target.
- Stress/spike app metric snapshots were captured immediately after k6 exits, before the async backlog finished draining; final database state was verified after drain.
- Summary JSON exports contain per-run identifiers and an ephemeral access token; they are kept outside version control and should not be committed.

## 7. Reproduction commands (archived isolated run — historical)

> These commands document the archived isolated benchmark, not the current procedure. The current application configuration hardcodes RabbitMQ vhost `/`, so the `RABBITMQ_VHOST=orderflow-load` environment variable below does not isolate a current run. For the current shared-resource workflow, use the Phase 3 run above and [`../load-tests/README.md`](../load-tests/README.md).

All commands are from the repository root. Export PostgreSQL/RabbitMQ credential variables from `.env` in your shell first; this report does not include secrets.

```bash
# 1. Isolated infrastructure resources (one-time)
docker exec orderflow-postgres psql -U "$POSTGRES_USER" -d postgres -c "CREATE DATABASE orderflow_load"
POSTGRES_DB=orderflow_load npm run prisma:deploy --prefix backend

curl -u "$RABBITMQ_USER:$RABBITMQ_PASSWORD" -X PUT \
  "http://localhost:15672/api/vhosts/orderflow-load" \
  -H 'content-type: application/json' -d '{}'
curl -u "$RABBITMQ_USER:$RABBITMQ_PASSWORD" -X PUT \
  "http://localhost:15672/api/permissions/orderflow-load/$RABBITMQ_USER" \
  -H 'content-type: application/json' \
  -d '{"configure":".*","write":".*","read":".*"}'

# 2. Build and start the isolated instance (keep running in another terminal)
npm run build --prefix backend
env PORT=3100 NODE_ENV=test \
  POSTGRES_DB=orderflow_load REDIS_DB=2 RABBITMQ_VHOST=orderflow-load \
  METRICS_PORT=9110 \
  ORDER_CREATE_RATE_LIMIT=10000 AUTH_LOGIN_RATE_LIMIT=500 AUTH_SIGNUP_RATE_LIMIT=500 \
  LOG_LEVEL=warn \
  npm run start --prefix backend -- --all

# 3. Validate scripts (optional) and run scenarios sequentially
k6 inspect load-tests/scenarios/smoke.js
BASE_URL=http://localhost:3100/api/v1 npm run test:load -- smoke
BASE_URL=http://localhost:3100/api/v1 VUS=50 DURATION=2m npm run test:load -- normal
# Wait for async backlog/outbox to drain between capacity runs (queries below)
BASE_URL=http://localhost:3100/api/v1 MAX_VUS=200 npm run test:load -- stress
# Wait for async backlog/outbox to drain before the next capacity run (queries below)
BASE_URL=http://localhost:3100/api/v1 VUS=10 MAX_VUS=100 npm run test:load -- spike
# Wait for async backlog/outbox to drain before the consistency/flow scenarios
BASE_URL=http://localhost:3100/api/v1 npm run test:load -- idempotency
BASE_URL=http://localhost:3100/api/v1 npm run test:load -- inventory
BASE_URL=http://localhost:3100/api/v1 npm run test:load -- e2e
```

Optional summary capture (outside version-controlled trees, e.g. ignored `load-tests/results/`):

```bash
mkdir -p load-tests/results
BASE_URL=http://localhost:3100/api/v1 \
  k6 run --summary-export load-tests/results/stress-summary.json \
  load-tests/scenarios/stress.js
```

Read-only post-run database checks (replace placeholders with identifiers from setup context / summary):

```sql
SELECT status, count(*) FROM orders WHERE customer_id = '<customerId>' GROUP BY 1;
SELECT status, count(*) FROM outbox_events GROUP BY 1;
SELECT available_quantity, reserved_quantity FROM inventories i
JOIN products p ON p.id = i.product_id WHERE p.id = '<productId>';
```

Additional verification queries and explanations are in [`load-tests/README.md`](../load-tests/README.md).
