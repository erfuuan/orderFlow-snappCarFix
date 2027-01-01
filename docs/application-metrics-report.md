# OrderFlow application metrics report

> **Historical Phase 2 report (31 December 2026).** This file preserves the Phase 2 implementation, verification commands and measured results. At the end of Phase 2, distributed tracing, OpenTelemetry SDK instrumentation and Grafana dashboard JSON had not yet been added; Phases 3–4 added them (see [`distributed-tracing-report.md`](distributed-tracing-report.md) and [`grafana-dashboards-report.md`](grafana-dashboards-report.md)). The current local metrics behavior differs from the Phase 2 fixed-port design: with `METRICS_PORT` unset, current code binds an ephemeral port and atomically registers a file-SD target under `deploy/monitoring/prometheus/targets/`; `deploy/monitoring/prometheus/prometheus.yml` now uses `file_sd_configs`, and `prometheus.local-physical.yml` is a legacy static example. Docker Compose still sets `METRICS_PORT=9100`. Current setup is in [`../README.md`](../README.md) and [`architecture.md`](architecture.md); the measurements below remain historical evidence from Phase 2.

This report describes Phase 2 application metrics for OrderFlow, implemented on 31 December 2026 with `prom-client`. Phase 1 monitoring infrastructure was already running at that time.

Every runtime status below comes from commands that were actually executed against the local processes, the isolated Docker split deployment used in Phase 2, and Prometheus.

## Architecture

Each application process owns one Prometheus registry, default Node.js runtime metrics, custom `orderflow_*` metrics, and a dedicated `GET /metrics` listener. Prometheus pulls those endpoints. Business code never calls Prometheus. The fixed local port labels in the Phase 2 diagram below are historical; current local processes bind ephemeral ports and advertise themselves through file-SD target JSON.

```mermaid
flowchart LR
  subgraph processes["OrderFlow processes"]
    All["--all or --backend<br/>API :3000<br/>metrics :9100"]
    Pay["payment worker<br/>metrics :9101 / Docker :9100"]
    Dig["digital worker"]
    Sub["subscription worker"]
    Phy["physical worker<br/>metrics :9104 / Docker :9100"]
    Out["outbox worker"]
    Rec["recovery worker"]
  end

  subgraph mon["Monitoring stack"]
    Prom["Prometheus :9090"]
    Graf["Grafana :3002"]
  end

  RMQ["RabbitMQ :15692"]
  PG["PostgreSQL"]
  Redis["Redis"]

  All -->|"GET /metrics"| Prom
  Pay -->|"GET /metrics"| Prom
  Dig -->|"GET /metrics"| Prom
  Sub -->|"GET /metrics"| Prom
  Phy -->|"GET /metrics"| Prom
  Out -->|"GET /metrics"| Prom
  Rec -->|"GET /metrics"| Prom
  Prom -->|"scrape /metrics and /metrics/per-object"| RMQ
  Graf -->|"PromQL"| Prom
  All --> PG
  All --> Redis
  Out --> PG
```

`ObserveModule` remains the single observability module. It still configures Pino and optional NestJS Observe, and now also registers the metrics providers. Existing in-process outbox counters stay in `OutboxPublisherService`; Prometheus metrics are recorded beside them.

## Created and modified files

Created:

- `backend/src/infrastructure/observe/metrics/metrics.constants.ts`
- `backend/src/infrastructure/observe/metrics/metrics.service.ts`
- `backend/src/infrastructure/observe/metrics/metrics-server.service.ts`
- `backend/src/infrastructure/observe/metrics/metrics-snapshot.service.ts`
- `backend/src/infrastructure/observe/metrics/metrics.middleware.ts`
- `backend/src/infrastructure/observe/metrics/http-route.ts`
- unit specs next to those files
- `backend/test/metrics.e2e-spec.ts`
- `backend/test/metrics-flows.e2e-spec.ts`
- `deploy/monitoring/prometheus/prometheus.yml`
- `deploy/monitoring/prometheus/prometheus.docker.yml`
- `deploy/monitoring/prometheus/prometheus.local-physical.yml`
- `docs/application-metrics-report.md`

Modified for metrics:

- `backend/package.json`, `backend/package-lock.json` (`prom-client@15.1.3`; lockfile also records nested `chokidar@6.0.1` so Docker `npm ci` stays in sync)
- `backend/src/infrastructure/observe/observe.module.ts`
- `backend/src/config/configuration.ts`, `env.validation.ts`, `env.validation.spec.ts`
- `backend/src/database/prisma.service.ts` (`getPoolStats()` on the existing `pg` pool)
- `backend/src/infrastructure/redis/redis.service.ts`
- `backend/src/infrastructure/rabbitmq/rabbitmq.service.ts`, `rabbitmq.producer.ts`, `rabbitmq.consumer-host.ts`
- `backend/src/infrastructure/outbox/services/outbox-publisher.service.ts`
- orders, cancel, retry, payments, payment/digital/subscription/physical workers and consumers, fulfillment claim/recovery, dashboard cache
- `.env.example`, local `.env`, `deploy/apps/docker-compose.yml`, `deploy/monitoring/docker-compose.yml` (`host.docker.internal:host-gateway`)
- `README.md`
- existing unit tests whose constructors needed the optional metrics dependency

No database tables, migrations, queues or workers were added.

## Installed dependency

```text
prom-client@15.1.3
```

The package is compatible with Node.js 22 and NestJS 12. Docker builds still use `npm ci`. OpenTelemetry SDK packages were not installed. `prom-client` currently prints an upstream deprecation notice in favour of `@prometheus-io/client`; this phase keeps `prom-client` as specified.

## Metrics registry lifecycle

`MetricsService` constructs one `Registry` per process. Custom metrics are registered on that registry only. `collectDefaultMetrics({ register })` runs once when metrics are enabled and `process_cpu_user_seconds_total` is not already present.

NestJS injects a single `MetricsService` because `ObserveModule` is global. Tests that construct the service directly create their own registry, which avoids duplicate registration on the default global registry.

Recording methods wrap updates in `safe()`: if metrics are disabled or a metric update throws, the business path continues and a warning is logged.

## Metrics server

`MetricsServerService` starts a native `node:http` server during `onApplicationBootstrap` and closes it during shutdown. It serves only `GET /metrics`. Other paths return 404. There is no JWT check on this internal listener.

Startup errors are logged. A failed bind does not crash the process. `started` prevents a second listener in `--all`.

On scrape, runtime gauges for the PostgreSQL pool, Redis and RabbitMQ are refreshed from in-process state. The scrape itself does not query PostgreSQL.

## Process-specific ports and networking (Phase 2 historical)

> **Superseded for local processes.** In Phase 2, when `METRICS_PORT` was unset, the process mode selected a fixed port. Current code (`metrics-server.service.ts`) binds `server.listen(0)` whenever `METRICS_PORT` is unset, then atomically writes a Prometheus file-SD target JSON with the allocated port and labels under `deploy/monitoring/prometheus/targets/`. Startup removes files whose recorded PID is dead; graceful shutdown removes its own file. `METRICS_PORT=9100` remains the Docker Compose override. The table and listener URLs below are kept as Phase 2 verification evidence.

Phase 2 mode-selected ports when `METRICS_PORT` was unset:

| Mode | Port |
| --- | ---: |
| `--backend`, `--all` | 9100 |
| `--worker-payment` | 9101 |
| `--worker-digital` | 9102 |
| `--worker-subscription` | 9103 |
| `--worker-physical` | 9104 |
| `--worker-outbox` | 9105 |
| `--worker-recovery` | 9106 |

Docker Compose overrides every container to `METRICS_PORT=9100` and `METRICS_HOST=0.0.0.0`. Containers have separate network namespaces, so the shared internal port is correct. Worker metrics ports are not published.

Local `.env` uses `METRICS_HOST=0.0.0.0` because Prometheus runs in Docker and scrapes host processes through `host.docker.internal`. The code default is `127.0.0.1`. Binding `0.0.0.0` makes `/metrics` reachable on host interfaces; it should stay on a trusted development machine or private network.

Phase 2 verified local listeners (fixed-port behavior at that time):

- `http://127.0.0.1:9100/metrics` for `--all`
- `http://127.0.0.1:9104/metrics` for `--worker-physical`

Phase 2 verified Docker listeners on the Compose network: `backend:9100` and `worker-payment|digital|subscription|physical|outbox|recovery:9100`. All returned HTTP 200 and `text/plain; version=0.0.4; charset=utf-8`. Worker containers published only the image's `3000/tcp` metadata; metrics ports were not mapped to the host.

## Metric catalog

50 custom metric families are registered. Runtime metrics come from `prom-client` and are not duplicated.

| Metric | Type | Labels |
| --- | --- | --- |
| `orderflow_http_requests_total` | counter | `method`, `route`, `status_code` |
| `orderflow_http_request_duration_seconds` | histogram | `method`, `route`, `status_code` |
| `orderflow_http_requests_in_flight` | gauge | `method`, `route` |
| `orderflow_orders_created_total` | counter | none |
| `orderflow_order_status_transitions_total` | counter | `from_status`, `to_status` |
| `orderflow_order_end_to_end_duration_seconds` | histogram | `outcome` |
| `orderflow_order_idempotency_requests_total` | counter | `outcome` (`created`, `replay`, `conflict`) |
| `orderflow_payment_attempts_total` | counter | none |
| `orderflow_payment_outcomes_total` | counter | `outcome` |
| `orderflow_payment_duration_seconds` | histogram | `outcome` |
| `orderflow_payment_reconciliation_total` | counter | `outcome` |
| `orderflow_payment_reconciliation_duration_seconds` | histogram | `outcome` |
| `orderflow_payment_active_jobs` | gauge | none |
| `orderflow_fulfillment_attempts_total` | counter | `product_type` |
| `orderflow_fulfillment_outcomes_total` | counter | `product_type`, `outcome`, `reason` |
| `orderflow_fulfillment_duration_seconds` | histogram | `product_type`, `outcome` |
| `orderflow_fulfillment_active_jobs` | gauge | `product_type` |
| `orderflow_rabbitmq_messages_received_total` | counter | `worker` |
| `orderflow_rabbitmq_message_dispositions_total` | counter | `worker`, `disposition` |
| `orderflow_rabbitmq_message_processing_duration_seconds` | histogram | `worker` |
| `orderflow_rabbitmq_duplicate_messages_total` | counter | `worker` |
| `orderflow_rabbitmq_publish_total` | counter | `outcome` |
| `orderflow_rabbitmq_publish_duration_seconds` | histogram | `outcome` |
| `orderflow_rabbitmq_connection_up` | gauge | none |
| `orderflow_outbox_claimed_total` | counter | none |
| `orderflow_outbox_publish_total` | counter | `outcome` |
| `orderflow_outbox_publish_duration_seconds` | histogram | `outcome` |
| `orderflow_outbox_publication_lag_seconds` | histogram | none |
| `orderflow_outbox_events` | gauge | `status` |
| `orderflow_outbox_oldest_pending_age_seconds` | gauge | none |
| `orderflow_outbox_active_jobs` | gauge | none |
| `orderflow_metrics_snapshot_success` | gauge | none |
| `orderflow_metrics_snapshot_timestamp_seconds` | gauge | none |
| `orderflow_recovery_runs_total` | counter | `recovery_type`, `outcome` |
| `orderflow_recovery_duration_seconds` | histogram | `recovery_type` |
| `orderflow_recovery_items_total` | counter | `recovery_type`, `outcome` |
| `orderflow_expired_leases_total` | counter | `recovery_type` |
| `orderflow_retry_scheduled_total` | counter | `trigger`, `product_type` |
| `orderflow_retry_exhausted_total` | counter | `trigger`, `product_type` |
| `orderflow_redis_connection_up` | gauge | none |
| `orderflow_redis_operations_total` | counter | `operation`, `outcome` |
| `orderflow_redis_operation_duration_seconds` | histogram | `operation` |
| `orderflow_cache_requests_total` | counter | `result` (`hit`, `miss`, `fallback`) |
| `orderflow_distributed_lock_attempts_total` | counter | `outcome` |
| `orderflow_distributed_lock_acquisition_duration_seconds` | histogram | `outcome` |
| `orderflow_postgres_pool_connections` | gauge | none |
| `orderflow_postgres_pool_idle_connections` | gauge | none |
| `orderflow_postgres_pool_waiting_requests` | gauge | none |
| `orderflow_postgres_pool_max_connections` | gauge | none |
| `orderflow_postgres_pool_active_connections` | gauge | none |

Process identity comes from Prometheus target labels `job`, `instance` and `process`.

## Histogram buckets

- HTTP: `[0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10]` seconds. Local API work is typically a few milliseconds, so the lower buckets make p50/p95 useful.
- Payment, fulfillment, RabbitMQ, outbox, recovery: `[0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30]`.
- Order end-to-end and outbox publication lag: `[0.5, 1, 2.5, 5, 10, 30, 60, 120, 300, 600, 1800]`.
- Redis and locks: `[0.001, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1]`.

Summaries were not used. Histograms can be aggregated across instances before `histogram_quantile()`.

## Instrumentation points

HTTP middleware runs for every Nest route, including requests rejected by guards or validation. It increments in-flight immediately, records duration with `process.hrtime.bigint()`, and decrements on `finish` or `close`. A `recorded` flag prevents double counting. `/metrics` is excluded. Route labels use the Nest template when `request.route.path` exists; otherwise UUIDs and numeric path segments are replaced. Aborted responses that never finished are recorded as `499`.

Orders:

- `OrdersService.create` records created + `NONE -> PENDING` only after the transaction commits.
- Idempotent replay and conflict increment only the idempotency counter.
- Cancel records `PENDING -> CANCELLED` after commit.

Payments:

- Provider attempts increment when a charge is claimed.
- Committed `succeeded` / `failed` / `timeout` / `exhausted` increment after the finalize transaction.
- Duplicate deliveries that do not finalize are not counted as successful payments.

Fulfillment:

- Shared `FulfillmentService` records attempts after a successful claim.
- Digital, subscription and physical workers record outcomes after their own commits, including `insufficient_inventory`.
- Active-job gauges increment around processing and decrement in `finally`.

RabbitMQ:

- Consumer host counts received deliveries and processing duration.
- Consumers count successful ACK, retry transfer, DLQ transfer and requeue.
- Producer counts confirmed publication and publication failure.
- Connection gauge follows the recovering connection.

Outbox publisher records claimed counts, confirmed/failure/retry publication, duration and lag after confirm.

Recovery crons keep the existing Nest schedule. They record run outcome, duration, recovered items, expired leases and retries.

Redis instrumentation covers ping, rate-limit eval, dashboard get/set, and lock acquire. Redis keys are not labels. Dashboard cache records hit, miss and PostgreSQL fallback.

## Database-backed gauges

Outbox gauges reuse `OutboxService.collectStats()`, which counts by status and reads the oldest pending `created_at`. Refresh runs on the existing scheduler when `SchedulerRegistry` exists. `--backend` has no scheduler, matching the current e2e assertion, so it performs one refresh at startup and still updates runtime gauges on scrape.

Refresh rules:

- one in-flight refresh at a time
- 5 second timeout
- on failure, keep previous gauge values and set `orderflow_metrics_snapshot_success` to 0
- never write zeros just because PostgreSQL failed
- only outbox-enabled processes collect these gauges

If two outbox collectors run, use `max by (status) (orderflow_outbox_events)`.

## PostgreSQL pool metrics

Prisma uses `@prisma/adapter-pg` over one `pg.Pool` owned by `PrismaService`. The pool exposes `totalCount`, `idleCount`, `waitingCount` and configured `max`. Active connections are `totalCount - idleCount`. No second pool and no postgres exporter were added.

Idle timeout can close unused connections, so a quiet worker may report `orderflow_postgres_pool_connections 0` until the next query. That is actual pool state.

## Cardinality protection

Allowed labels are bounded enumerations or normalized templates. High-cardinality identifiers remain in Pino logs. Failure reasons are mapped to `none`, `insufficient_inventory`, `business_failure`, `retry`, `exhausted`, `ownership_lost` and `transient`.

The live `--all` scrape contained 50 `orderflow_*` families and no `orderId`, `customerId`, `paymentId`, `messageId`, email, phone or tracking-code labels. The HTTP e2e test asserts that created order and customer IDs are absent from `/metrics`.

## Prometheus configuration

> **Phase 2 configuration snapshot (superseded for local mode).** The current `deploy/monitoring/prometheus/prometheus.yml` keeps the `prometheus`, `rabbitmq` and `rabbitmq-per-object` jobs and replaces the static `orderflow-local` targets with `file_sd_configs` over `/etc/prometheus/targets/*.json` (the monitoring Compose service mounts `deploy/monitoring/prometheus/targets` read-only). Prometheus refreshes that directory every 5 seconds, so ephemeral local ports need no Prometheus restart. `prometheus.docker.yml` still statically scrapes `backend:9100` and the six worker services. `prometheus.local-physical.yml` remains a historical static overlay and is not the current local default. The `promtool` and target verification below records Phase 2 results against the static files.

At the time of Phase 2, default `deploy/monitoring/prometheus/prometheus.yml` kept the Phase 1 jobs and added:

```yaml
- job_name: orderflow-local
  static_configs:
    - targets: ['host.docker.internal:9100']
      labels: { process: all }
    - targets: ['host.docker.internal:9104']
      labels: { process: physical }
```

`prometheus.docker.yml` scrapes `backend:9100` and the six worker service names. Copy it over `prometheus.yml` only while the split Docker stack is running. `promtool check config` succeeded for all three files at that time.

Configuration changes were applied by restarting Prometheus without deleting `orderflow-prometheus-data`; target changes on the current local file-SD configuration are picked up without a restart.

## Runtime verification

### Checks

| Check | Result |
| --- | --- |
| Unit tests | 45 files, 272 tests passed |
| E2E tests | 32 files, 176 tests passed |
| Typecheck | passed |
| Lint | passed |
| Production build | passed |
| Prisma schema | valid |
| Application and monitoring Compose config | valid |
| `promtool check config` | SUCCESS for local, Docker and local-physical files |

Local `--all` health: `{"status":"ok","checks":{"postgres":"up","redis":"up","rabbitmq":"up"}}`. Frontend `http://127.0.0.1:3001/login` was not running during final verification.

### Local Prometheus targets

```text
orderflow-local host.docker.internal:9100 up
orderflow-local host.docker.internal:9104 up
prometheus localhost:9090 up
rabbitmq rabbitmq:15692 up
rabbitmq-per-object rabbitmq:15692 up
```

Local queries after scrapes and extra HTTP traffic:

```text
sum(rate(orderflow_http_requests_total[5m]))
  0.32857005736082506

histogram_quantile(0.95, sum by (le) (rate(orderflow_http_request_duration_seconds_bucket[5m])))
  0.019817668565167795

sum by (product_type, outcome) (increase(orderflow_fulfillment_outcomes_total[5m]))
  PHYSICAL success 1.1111111111111112
  PHYSICAL failed  1.1111111111111112
  SUBSCRIPTION success 1.125
  DIGITAL success 1.125

sum by (outcome) (increase(orderflow_payment_outcomes_total[5m]))
  succeeded 2.2222222222222223

sum by (status) (orderflow_outbox_events{process="all"})
  PENDING 0
  PROCESSING 0
  FAILED 0
  PUBLISHED 533

count(rabbitmq_queue_messages{job="rabbitmq-per-object", vhost="/"})
  12
```

`increase()` can report 0 when a series first appears already at its post-traffic value. Extra traffic was generated after a baseline scrape so rates and increases became visible.

### Isolated Docker split deployment

The backend image built with `npm ci`. The split stack ran with `--profile physical` against `orderflow_dockerfix`, Redis DB 2 and vhost `orderflow-dockerfix`, with the API published on host port 3010 so local `:3000` stayed untouched.

All seven application metrics endpoints returned 200. Prometheus Docker targets:

```text
orderflow-backend backend:9100 up
orderflow-workers worker-payment:9100 up
orderflow-workers worker-digital:9100 up
orderflow-workers worker-subscription:9100 up
orderflow-workers worker-physical:9100 up
orderflow-workers worker-outbox:9100 up
orderflow-workers worker-recovery:9100 up
```

Isolated flows:

- mixed DIGITAL + SUBSCRIPTION + PHYSICAL order `887daa9a-8298-484b-a7b0-6c7f136dce3e` completed with payment `SUCCEEDED`
- zero-inventory physical order `0cbe568f-62a3-4700-a755-6091bdacf164` failed with `INSUFFICIENT_INVENTORY`
- a later mixed order completed and a later empty-inventory order failed the same way
- one earlier mixed order failed because the simulated payment failed

Docker PromQL after those later flows:

```text
sum(rate(orderflow_http_requests_total{job="orderflow-backend"}[5m]))
  0.2928741666666667

histogram_quantile(0.95, sum by (le) (rate(orderflow_http_request_duration_seconds_bucket{job="orderflow-backend"}[5m])))
  0.021166108309096907

sum by (product_type, outcome) (increase(orderflow_fulfillment_outcomes_total{job="orderflow-workers"}[5m]))
  DIGITAL success 1.0643666666666667
  SUBSCRIPTION success 1.08725
  PHYSICAL success 1.101375
  PHYSICAL failed 1.101375

sum by (outcome) (increase(orderflow_payment_outcomes_total{job="orderflow-workers"}[5m]))
  succeeded 2.3072166666666667

sum by (status) (orderflow_outbox_events{job="orderflow-workers",process="outbox"})
  PENDING 0
  PROCESSING 0
  FAILED 0
  PUBLISHED 13

count(rabbitmq_queue_messages{job="rabbitmq-per-object", vhost="/"})
  12
```

Instant Docker counters also showed payment `failed=1`, `succeeded=4`, physical `insufficient_inventory=2`. The failed-payment series already existed at first scrape, so its 5-minute `increase()` was 0 even though the counter was present.

The Docker application stack was then stopped without removing volumes. Prometheus was switched back to the local scrape file.

### Monitoring outage

Prometheus was stopped. `GET /api/v1/health/ready` stayed 200, `GET :9100/metrics` stayed 200, signup returned 201, product creation returned 201, and order creation returned 201. The `--all` process then completed that digital order. After Prometheus started again, all five local targets were `up`. Persistent Prometheus and Grafana volumes remained.

## Performance considerations

- Recording is in-process and synchronous, with no network call.
- HTTP timing uses monotonic clocks.
- Database work for gauges is periodic, not per scrape.
- Redis instrumentation covers the operations the application already wraps.
- Snapshot refresh cannot overlap.
- Metrics exceptions are swallowed after a warning.

Observed local p95 HTTP latency after metrics was about 20 ms. No separate benchmark was run; the implementation adds only in-memory counter updates on the request and worker paths.

## Failure scenarios

| Failure | Behaviour |
| --- | --- |
| Prometheus stopped | API and workers continue; process `/metrics` still works |
| Metrics listener bind failure | Error is logged; business process continues |
| Metric update throws | Warning log; business result unchanged |
| Outbox snapshot query fails or times out | Last gauge values kept; `orderflow_metrics_snapshot_success=0` |
| Process crash after commit, before recording | Counter under-count; PostgreSQL remains correct |
| Duplicate RabbitMQ delivery | Duplicate counter may increment; successful payment/fulfillment counters increment only after a new commit |

Exactly-once metrics were not attempted. No extra tables were added.

## Remaining limitations

- Counters are operational, not an audit or financial ledger.
- A crash between commit and recording under-counts.
- `increase()` needs at least two scrapes after a series appears.
- `--backend` cannot run the periodic snapshot cron because that mode has no scheduler.
- Local `METRICS_HOST=0.0.0.0` is required for Docker Prometheus to scrape host processes and is broader than loopback.
- The Phase 2 static physical local target on `9104` was down when `--worker-physical` was not running. Current local mode uses file-SD registrations and does not require a fixed port; a hard-killed process can leave a stale target JSON until a later process startup prunes dead PIDs.
- Queue depth remains a RabbitMQ plugin metric, not an application metric.
- Grafana dashboards and tracing were later phases; the dated Phase 3/4 reports now document them.
- The demonstration frontend was not running during the Phase 2 final health check.

## Design alternatives and trade-offs

- A Nest interceptor would miss some guard and middleware failures. HTTP middleware plus response lifecycle hooks covers those paths.
- Serving `/metrics` on the API port would expose an unauthenticated metrics route on the public listener. A dedicated port keeps that surface internal.
- Pushing metrics or writing them to PostgreSQL would couple order processing to monitoring storage.
- Per-instance default labels were omitted because Prometheus target labels already identify process and instance.
- Summaries would make cross-instance percentiles harder. Histograms were chosen instead.

## Interview preparation

### 1. Counter vs Gauge vs Histogram vs Summary

A counter only increases, except on process restart. OrderFlow uses counters for requests, created orders and payment outcomes, for example `orderflow_http_requests_total`. A gauge can go up or down: in-flight requests, pool connections, outbox pending count. A histogram counts observations into buckets and also stores `_sum` and `_count`; request duration uses this. A summary calculates quantiles inside the process and cannot be aggregated correctly across instances.

### 2. Why Histogram was selected for latency

HTTP, payment and fulfillment latency need p95/p99 across scrapes and, later, across replicas. Histograms keep buckets that Prometheus can sum. A summary would compute p95 inside one process only.

### 3. How p50, p95 and p99 are calculated

Prometheus estimates the quantile from histogram buckets:

```promql
histogram_quantile(0.95, sum by (le) (rate(orderflow_http_request_duration_seconds_bucket[5m])))
```

The same query with `0.50` or `0.99` gives p50 and p99. During Docker verification, backend p95 was about `0.021` seconds.

### 4. Why averaging percentiles across instances is incorrect

The average of instance p95 values is not the p95 of the combined traffic. Sum the buckets first, then calculate the quantile once:

```promql
histogram_quantile(0.95, sum by (le) (rate(orderflow_http_request_duration_seconds_bucket[5m])))
```

### 5. What metric cardinality means

Cardinality is the number of unique label combinations. Each combination is a stored time series. Unbounded labels such as order ID can create millions of series and make Prometheus expensive or unstable.

### 6. Why order IDs must not be metric labels

Every order would create new series for requests, payments and fulfillment. OrderFlow keeps `orderId` in Pino logs and uses bounded labels such as `route="/api/v1/orders/:id"` and `product_type="DIGITAL"`.

### 7. RED Method

RED is Rate, Errors, Duration for request-driven services. In OrderFlow:

```promql
sum(rate(orderflow_http_requests_total[5m]))
sum(rate(orderflow_http_requests_total{status_code=~"5.."}[5m]))
histogram_quantile(0.95, sum by (le) (rate(orderflow_http_request_duration_seconds_bucket[5m])))
```

### 8. USE Method

USE is Utilization, Saturation, Errors for resources. Examples: CPU from `process_cpu_user_seconds_total`, pool saturation from `orderflow_postgres_pool_waiting_requests`, Redis or RabbitMQ connection gauges at 0.

### 9. Prometheus pull-based architecture

Prometheus scrapes `/metrics` every 15 seconds. OrderFlow does not push and does not need Prometheus to be up in order to process orders.

### 10. Why workers need dedicated metrics endpoints

Worker modes use `NestFactory.createApplicationContext()` and open no business HTTP port. A native metrics server still exposes that process's registry without starting the API.

### 11. Why PostgreSQL remains the source of truth

A counter can be lost on crash and resets on restart. Order status, payment status and inventory live in PostgreSQL. Dashboards and finance reports must read the database, not `orderflow_orders_created_total`.

### 12. Why business metrics are recorded after commit

If a counter incremented inside a transaction that later rolled back, metrics would claim an order or payment that does not exist. OrderFlow records created orders, payment outcomes and fulfillment outcomes only after the transaction returns successfully.

### 13. How duplicate deliveries affect metrics

A redelivered message increments `orderflow_rabbitmq_messages_received_total` and may increment `orderflow_rabbitmq_duplicate_messages_total`. It does not increment successful payment or fulfillment counters unless a new commit happens.

### 14. How monitoring behaves during infrastructure failures

If Prometheus is down, scraping stops and OrderFlow continues. If PostgreSQL snapshot refresh fails, outbox gauges stay at the last good value and snapshot success becomes 0. If Redis is down, Redis operation failure counters increase and connection gauges drop, while the existing fail-open or fail-closed business rules stay unchanged.

### 15. How metrics can support worker autoscaling

Useful signals are RabbitMQ queue depth, `orderflow_fulfillment_active_jobs`, `orderflow_payment_active_jobs`, processing duration and outbox pending age. Scale a worker when backlog and lag rise while the process is healthy.

### 16. Why CPU utilization alone is insufficient for worker autoscaling

A worker can be blocked on PostgreSQL locks, RabbitMQ prefetch or provider timeout while CPU stays low. Queue backlog and active jobs show waiting work that CPU does not.

### 17. How to monitor queue backlog and outbox publication lag

Broker backlog:

```promql
rabbitmq_queue_messages{job="rabbitmq-per-object", vhost="/"}
```

Outbox:

```promql
max by (status) (orderflow_outbox_events)
max(orderflow_outbox_oldest_pending_age_seconds)
histogram_quantile(0.95, sum by (le) (rate(orderflow_outbox_publication_lag_seconds_bucket[5m])))
```

### 18. How Prometheus handles counter resets

When a process restarts, counters return to 0. `rate()` and `increase()` detect the reset and do not treat the drop as negative traffic. Instant counter values after restart are not lifetime totals.

### 19. How to aggregate metrics across multiple worker instances

Sum counters and histogram buckets by the labels that matter:

```promql
sum by (product_type, outcome) (rate(orderflow_fulfillment_outcomes_total[5m]))
```

Do not sum database-wide gauges from every replica. Use `max` for `orderflow_outbox_events`.

### 20. Operational metrics vs financial reporting

`orderflow_payment_outcomes_total{outcome="succeeded"}` is a process counter for operations. Revenue, captured payments and inventory valuation must be queried from PostgreSQL. Metrics can miss events after a crash and reset when a process restarts.
