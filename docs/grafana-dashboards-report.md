# OrderFlow Grafana dashboards report

This report describes Phase 4 Grafana monitoring dashboards for OrderFlow, implemented on 31 December 2026. Phase 1 monitoring infrastructure, Phase 2 `prom-client` metrics and Phase 3 OpenTelemetry tracing were already in place. This phase adds visualization only. Backend code, tables, queues, workers and metric families were not changed.

> **Historical Phase 4 report (31 December 2026).** This file preserves the dashboard design, implementation and measured runtime verification from Phase 4. The local scrape/port details below (`--all` on fixed local ports 9100 and `worker-physical` on 9104 using the then-static `prometheus.yml`, with `prometheus.local-physical.yml` available) are historical. Current local OrderFlow processes bind an ephemeral metrics port when `METRICS_PORT` is unset and write file-SD target JSON under `deploy/monitoring/prometheus/targets/`; `deploy/monitoring/prometheus/prometheus.yml` uses `file_sd_configs` for job `orderflow-local` and the dashboards continue to work because queries filter by `job`/`process`/`instance` rather than fixed instance names. Docker Compose still uses `prometheus.docker.yml` with static `backend:9100` and `worker-*:9100`. Current setup is in [`../README.md`](../README.md) and [`architecture.md`](architecture.md); the historical verification results below are preserved unchanged.

Every runtime status below comes from commands that were actually executed against the local `--all` process, the standalone physical worker, Prometheus, Grafana and Jaeger. The split Docker application stack was not running during this verification pass.

## Created and modified files

Created:

- `deploy/monitoring/grafana/dashboards/api-overview.json`
- `deploy/monitoring/grafana/dashboards/rabbitmq-workers.json`
- `deploy/monitoring/grafana/dashboards/business-operations.json`
- `deploy/monitoring/grafana/dashboards/system-resources.json`
- `docs/grafana-dashboards-report.md`

Modified:

- `README.md`

Removed:

- `deploy/monitoring/grafana/dashboards/.gitkeep`

Reused without change:

- `deploy/monitoring/grafana/provisioning/dashboards/dashboards.yml`
- `deploy/monitoring/grafana/provisioning/datasources/datasources.yml`
- `deploy/monitoring/docker-compose.yml`
- `deploy/monitoring/prometheus/prometheus.yml`
- `deploy/monitoring/prometheus/prometheus.docker.yml`

Dashboard JSON is mounted read-only at `/etc/grafana/dashboards`. Grafana 13.4.1 loads it through the existing file provider into folder `OrderFlow` (`folderUid: orderflow`). Data source UIDs remain `prometheus` and `jaeger`.

## Dashboard names and UIDs

| Title | UID | Data panels | URL |
| --- | --- | ---: | --- |
| OrderFlow \| API Overview | `orderflow-api-overview` | 17 | `http://localhost:3002/d/orderflow-api-overview` |
| OrderFlow \| RabbitMQ & Workers | `orderflow-rabbitmq-workers` | 44 | `http://localhost:3002/d/orderflow-rabbitmq-workers` |
| OrderFlow \| Business Operations | `orderflow-business-operations` | 30 | `http://localhost:3002/d/orderflow-business-operations` |
| OrderFlow \| System Resources | `orderflow-system-resources` | 34 | `http://localhost:3002/d/orderflow-system-resources` |

All four dashboards use schemaVersion 39, default range `now-1h` to `now`, refresh `10s`, and English labels. Each dashboard links to Jaeger UI, Grafana Explore and the other three OrderFlow dashboards.

## Operational dashboards and the OrderFlow business dashboard

The Grafana dashboards are operational. They show rates, errors, latency, queue depth, worker dispositions, connection state and process resources.

The Next.js application at `http://localhost:3001` is the customer-facing demonstration dashboard. It reads PostgreSQL through authenticated APIs and can use Redis cache. It is not a substitute for Prometheus.

PostgreSQL remains the business source of truth. Grafana counters can miss a commit if a process crashes before recording. Selected-period `increase()` values are observed metric increments, not distinct order counts. Successful payment counters are not revenue.

## Shared design

- KPI stats sit at the top of each dashboard.
- Time-series charts show trends.
- Tables show endpoint breakdowns.
- Bar gauges show heap and pool utilization.
- State timelines show scrape and RabbitMQ connection state.
- Green is healthy or successful. Red is failed. Orange is warning or retry. Blue is normal traffic. Purple is latency or asynchronous work.
- Missing telemetry stays empty. Panels use `—` rather than a fabricated healthy zero when the source is unavailable.
- `$__rate_interval` is used for rates. `$__range` is used for selected-period totals.
- Histogram buckets are aggregated with `sum by (le)` or `sum by (<label>, le)` before `histogram_quantile()`. Instance-level percentiles are never averaged.

Color conventions and thresholds are demonstration values, not production SLOs. Alertmanager was not added.

## Dashboard variables

| Variable | Dashboards | Source |
| --- | --- | --- |
| `$job` | all | `query_result(count by (job) (up{job=~"orderflow-.*"} == 1))` |
| `$instance` | all | `query_result(up{job=~"$job"} == 1)` |
| `$process` | all | `label_values(orderflow_postgres_pool_max_connections{job=~"$job"}, process)` |
| `$route` | API Overview | `label_values(orderflow_http_requests_total{job=~"$job"}, route)` |
| `$product_type` | Business Operations | custom: `DIGITAL`, `SUBSCRIPTION`, `PHYSICAL`, `fulfillment` |
| `$queue` | RabbitMQ & Workers | application queues on the selected vhost |

All variables support multi-select and All where applicable. `$job` lists discovered OrderFlow jobs. RabbitMQ queries use only the default vhost `/`; test isolation uses namespaced queues and exchanges.

In the Phase 4 local verification, scrape labels were `job="orderflow-local"` with `process="all"` on `:9100` and `process="physical"` on `:9104`. In the current local file-SD configuration, the same `job="orderflow-local"` is used, while each process's JSON registration supplies `execution_mode`, `service_name`, `process`, a unique `instance` and PID metadata; the target port is whatever ephemeral port the process bound. Docker scrape labels remain `orderflow-backend` and `orderflow-workers` with per-service `process` values. The same JSON works for both because queries use `job=~"$job"` and process/instance labels rather than hard-coded local instance names. RabbitMQ queries always use `job="rabbitmq-per-object"`.

## Dashboard 01 — API Overview

RED dashboard for the HTTP API.

KPI row:

- Requests / sec
- Requests in period
- HTTP 5xx %
- HTTP 4xx %
- p95 latency
- In-flight requests

Traffic and errors: request rate, rate by method, rate by route, status distribution, 4xx and 5xx rates, aborted `499` requests.

Latency: p50/p95/p99, p95 by route, duration heatmap from the existing HTTP histogram, slowest endpoints by selected-period p95.

Endpoint table: route, request rate, request count, 5xx percentage, p95 and p99. Routes with no selected-period increase are omitted so idle routes do not produce `NaN` percentiles.

HTTP 5xx and 4xx ratios use a zero numerator only when the request total exists. If there are no requests, the panel stays empty.

## Dashboard 02 — RabbitMQ & Workers

KPI row:

- Ready messages on the four main queues
- Unacknowledged messages
- DLQ messages
- Active consumers on the four main queues
- Message processing rate
- Oldest pending Outbox event age

RabbitMQ panels use only `job="rabbitmq-per-object"` so aggregated `/metrics` series are not double-counted. The 12 application queues are:

- `orderflow.payment`, `.retry`, `.dlq`
- `orderflow.fulfillment.digital`, `.retry`, `.dlq`
- `orderflow.fulfillment.subscription`, `.retry`, `.dlq`
- `orderflow.fulfillment.physical`, `.retry`, `.dlq`

Publication rate uses `rabbitmq_queue_exchange_messages_published_total`. Consumption rate uses `rabbitmq_queue_messages_delivered_total`.

Worker panels cover received messages, ACK, retry transfer, DLQ transfer, requeue, duplicates, processing p95, active payment jobs and active fulfillment jobs.

Outbox database gauges use `max`, not `sum`, because every outbox collector exports the same database-wide counts. Publication throughput, failures, latency and lag are process counters and histograms.

Recovery panels use existing recovery and retry metrics only. Manual retry currently records `product_type="fulfillment"`. That is existing application behavior.

## Dashboard 03 — Business Operations

KPI row: orders created, completed transitions, failed transitions, partial failures, successful payments, payment success percentage.

These counters are operational. Status-transition counters are not current order-state counts. Repeated transitions are not distinct orders.

Orders: creation rate, transitions, completed/failed/partially failed rates, cancellations, idempotency outcomes, end-to-end p50/p95/p99.

Payments: attempts, succeeded, failed, timeout, reconciliation, duration, reconciliation duration, active jobs.

Fulfillment: attempts and outcomes by product type, digital/subscription/physical success throughput, duration, insufficient inventory, failure reasons, active jobs, retry and exhausted retry counts.

No revenue or order-amount metric exists, and none was invented.

## Dashboard 04 — System Resources

USE dashboard for the processes Prometheus already scrapes.

Service health: scrape targets up, RabbitMQ connection, Redis connection, process uptime, application instances, target timeline.

Node.js runtime uses default `prom-client` metrics: process CPU, resident memory, heap used/total/utilization, event loop lag, GC duration, active handles and requests, process restarts from `process_start_time_seconds` changes. CPU is process CPU, not host CPU. No node exporter or cAdvisor was added.

PostgreSQL panels are per-process pool metrics, not server-wide PostgreSQL metrics:

- `orderflow_postgres_pool_connections`
- `orderflow_postgres_pool_idle_connections`
- `orderflow_postgres_pool_active_connections`
- `orderflow_postgres_pool_waiting_requests`
- `orderflow_postgres_pool_max_connections`

Redis panels cover connection status, operation throughput and failures, p95 duration, cache hits/misses/ratio, PostgreSQL fallback and distributed lock outcomes.

Monitoring health covers target availability, scrape duration, scrape sample count and Outbox snapshot freshness.

## RED method

Rate: `sum(rate(orderflow_http_requests_total[$__rate_interval]))`.

Errors: selected-period 5xx and 4xx percentages, plus 4xx/5xx rate charts. Division by zero is avoided with `> 0` on the denominator.

Duration: `histogram_quantile()` over buckets aggregated by `le`. The KPI p95 uses `$__range` so a quiet current interval still shows the selected window. Trend charts use `$__rate_interval`.

## USE method

Utilization: process CPU rate, heap used/total, pool active/max.

Saturation: event loop lag, pool waiting requests, pool utilization, RabbitMQ ready/unacked depth, oldest Outbox age.

Errors: Redis operation failures, cache fallback, connection gauges at `0`, failed Outbox events, DLQ depth.

## Thresholds

These are demonstration thresholds.

| Signal | Warning | Critical |
| --- | --- | --- |
| HTTP p95 | above 250 ms | above 1 s |
| HTTP 5xx ratio | above 1% | above 5% |
| PostgreSQL pool utilization | above 70% | above 90% |
| PostgreSQL waiting requests | greater than 0 | — |
| Oldest pending Outbox age | above 10 s | above 60 s |
| Failed Outbox events | greater than 0 | — |
| DLQ messages | greater than 0 | — |
| Connection gauges | unhealthy at 0 | healthy at 1 |

Historical DLQ messages remain visible. During verification, vhost `/` still had `orderflow.payment.dlq = 33` and `orderflow.fulfillment.digital.dlq = 9`.

## Jaeger integration

The existing Jaeger data source UID `jaeger` is reused. Dashboard links open `http://localhost:16686/search` and Grafana Explore.

Investigation path for a slow or failed operation:

1. Use API Overview or Business Operations to find the time window, route or outcome.
2. Open Jaeger UI and search by service name (`orderflow-all`, `orderflow-api`, `orderflow-worker-payment`, `orderflow-worker-digital`, `orderflow-worker-subscription`, `orderflow-worker-physical`, `orderflow-worker-outbox`, `orderflow-worker-recovery`).
3. Narrow by operation name, Trace ID, or tag `order.id`.
4. Match the same `trace_id` in Pino logs.

Prometheus exemplars were not configured because the current application metrics do not expose them. Loki was not added.

During verification, Jaeger returned traces for isolated digital order `853861f0-f9ab-4475-979e-83d0f17f4ac1` when searched by `order.id`. Trace IDs were not invented.

## Automatic provisioning

`deploy/monitoring/docker-compose.yml` mounts:

- `./grafana/provisioning` to `/etc/grafana/provisioning` read-only
- `./grafana/dashboards` to `/etc/grafana/dashboards` read-only

The existing provider writes dashboards into folder OrderFlow every 30 seconds, with `allowUiUpdates: false`. After `docker restart orderflow-grafana`, `/api/search` still listed all four UIDs in folder OrderFlow. Logs showed:

```text
logger=provisioning.dashboard msg="starting to provision dashboards"
logger=provisioning.dashboard msg="finished to provision dashboards"
```

Grafana also logged missing optional `provisioning/plugins` and `provisioning/alerting` directories. Those directories were never part of this stack. Dashboard provisioning itself finished without errors.

Grafana users and the named volume `orderflow-grafana-data` were preserved. Grafana was not upgraded.

## PromQL validation

Every dashboard query was executed against the running Prometheus API after variable substitution for the local All case, then again through Grafana `/api/ds/query`.

Final instant validation after the last JSON edits:

- 126 queries returned series
- 16 queries returned empty results
- 0 queries failed

Empty results were no-activity series, not parse errors:

- API: 5xx rate, aborted `499` requests
- Business: partial failures, cancelled orders, payment reconciliation, exhausted retries
- RabbitMQ/workers: retry transfer, DLQ transfer, requeue, Outbox publication failures, expired leases, automatic retries, exhausted retry budgets
- System: Redis operation failures, PostgreSQL cache fallback

Zero fallbacks are used only where a missing error series would otherwise hide a real zero while request totals exist. Queries do not use blanket `or vector(0)` to conceal a down data source.

## Runtime verification (Phase 4 historical)

The Phase 4 local stack was `--all` on ports 3000/9100 plus the standalone physical worker on 9104, using the fixed-port static Prometheus config at that time. Isolated verification used a newly signed-up customer and newly created products. Historical development orders were not modified. DLQs were not purged. Prometheus data was not reset. Current local mode discovers processes through dynamic file-SD registrations instead of those fixed ports.

Observed isolated outcomes:

| Flow | Result |
| --- | --- |
| Digital order | `COMPLETED` |
| Subscription order | `COMPLETED` |
| Physical order | `COMPLETED` |
| Mixed order | first attempt failed on simulated payment decline; later mixed order `COMPLETED` |
| Simulated payment failure | observed `FAILED` |
| Insufficient inventory | paid order failed with `INSUFFICIENT_INVENTORY` |
| Manual retry | HTTP 202, then `COMPLETED` after restocking the isolated inventory row |
| Idempotent replay | HTTP 200 |
| Idempotency conflict | HTTP 409 |
| Duplicate digital delivery | isolated completed order stayed `COMPLETED`; `orderflow_rabbitmq_duplicate_messages_total{worker="digital"} = 1` |
| Dashboard cache | two `GET /dashboard/overview` calls returned 200; live counters showed `miss=1` and `hit=1` |

During this pass the `--all` process stopped and was started again. The physical worker stayed up. Counters that increment only after a process start can make `increase()` under-count until Prometheus has a pre-increment sample. Instant counter values were used to confirm duplicates, retries, cache results and idempotency after the restart.

Live checks after verification:

- API liveness and readiness: 200 / `postgres`, `redis`, `rabbitmq` up
- Frontend: 200
- Physical metrics listener: 200
- Phase 4 `:9100` exported 50 `orderflow_*` families
- Phase 4 Prometheus targets: `orderflow-local` 9100 and 9104, Prometheus, RabbitMQ and RabbitMQ per-object all up
- OpenTelemetry Collector, Jaeger, Grafana and Prometheus containers healthy
- Jaeger services included `orderflow-all` and the worker service names

## Visual verification

The four dashboards were opened in Grafana at a desktop viewport after login with the local environment credentials.

Checked:

- KPI hierarchy and readable titles after widening truncated stats
- Last 1 hour default and a last 15 minutes range change
- `$job=orderflow-local` and `$process=all` filtering
- RabbitMQ `$vhost=/` and queue All
- Historical DLQ lines at 33 and 9
- Empty states such as Outbox publication failures and Redis operation failures showing `No data`
- Jaeger search UI and Grafana Explore
- Dashboard links

Some long legends truncate instance names such as `physical host.docker.internal:9104`. Route legends on high-cardinality HTTP charts are dense but filterable through `$route`.

## Local and Docker compatibility

Phase 4 local verification used the then-static `prometheus.yml`. The current `prometheus.yml` keeps the same `orderflow-local` job name but discovers local processes through `file_sd_configs` over `targets/*.json`, so the dashboard queries and `$job`/`$process`/`$instance` variables remain valid when ports are ephemeral; `prometheus.local-physical.yml` is a legacy static example and is not the current local default. Docker compatibility is by query design and `prometheus.docker.yml` labels, not by a live split-stack scrape in this pass. Do not scrape the local and Docker Prometheus files at the same time.

## Remaining limitations

- Split Docker application containers were not running, so Docker target labels were not live-scraped in this pass.
- Jaeger storage is in-memory.
- `increase()` can under-count a counter whose first sample after a process start is already greater than zero.
- Manual retry metrics use `product_type="fulfillment"`.
- Payment reconciliation, automatic retries, DLQ transfers and Redis failures can be empty when those paths did not run.
- No host, container, PostgreSQL-server or Redis-server exporters exist.
- Grafana has no log datasource. Trace and log correlation is manual through Pino `trace_id`.
- Demonstration thresholds are not production SLOs.
- The customer demonstration dashboard remains a separate UI.

## Design decisions and trade-offs

- File-provisioned JSON was chosen over UI-built dashboards so the interview environment recreates the same views after restart.
- `$job` is limited to healthy OrderFlow jobs to avoid mixing stale Docker series with local traffic.
- `$vhost` defaults to `/` for the same isolation reason.
- Outbox gauges use `max` to avoid double counting.
- RabbitMQ panels use per-object metrics only.
- Missing activity stays empty. That is less pretty than a green zero, and more honest.
- No Alertmanager, Loki or extra exporters were added. The phase stays visualization.

## Interview preparation

1. **Why Grafana is used alongside Prometheus.** Prometheus stores and queries time series. Grafana turns those queries into dashboards, variables and links to Jaeger. OrderFlow keeps Prometheus as the metrics store and Grafana as the operator view.

2. **How the RED method is implemented.** API Overview shows request rate, 5xx/4xx error share, and p50/p95/p99 duration from `orderflow_http_requests_total` and `orderflow_http_request_duration_seconds_bucket`.

3. **How the USE method is implemented.** System Resources shows process CPU and heap utilization, pool waiting and saturation, and connection or Redis error signals. Host CPU is not claimed.

4. **Why histogram buckets are aggregated before calculating p95.** Percentiles are not averages. Two processes can each report p95 = 40 ms while the combined p95 is different. OrderFlow sums `_bucket` series by `le` first, then calls `histogram_quantile(0.95, ...)`.

5. **Why queue depth alone is insufficient for worker autoscaling.** A depth of 0 can mean healthy drain or a dead consumer. OrderFlow also shows consumers, ACK rate, unacked messages, processing p95, DLQ depth and Outbox age. Physical work can sit in `orderflow.fulfillment.physical` if that worker is stopped.

6. **How to detect a slow payment provider.** Watch `orderflow_payment_duration_seconds` p95, payment timeout outcomes, and Jaeger spans named `payment.provider.charge`. A slow provider raises duration before HTTP API latency necessarily moves.

7. **How to detect PostgreSQL pool saturation.** `orderflow_postgres_pool_waiting_requests > 0` or pool utilization above 70–90% on a process. These are pool metrics inside OrderFlow, not `pg_stat_activity`.

8. **How to detect a stuck Outbox publisher.** Oldest pending age above 10–60 s, pending gauge not draining, publication failures, or snapshot freshness growing while `orderflow_metrics_snapshot_success` is 0.

9. **How to detect a failing consumer.** Ready depth rising, consumers falling to 0, ACK rate dropping, retry or DLQ transfer rate rising, or processing p95 growing for that worker.

10. **How to detect excessive retries.** `orderflow_retry_scheduled_total`, retry queue depth, `orderflow_rabbitmq_message_dispositions_total{disposition="retry"}` and exhausted retry budgets. Manual fulfillment retry currently labels `product_type="fulfillment"`.

11. **How to investigate a failed order using metrics, logs and traces.** Business Operations shows the failed payment or fulfillment outcome. RabbitMQ shows whether the message was retried or dead-lettered. Jaeger search by `order.id` shows the payment or fulfillment span. Pino logs with the same `trace_id` show the application message. PostgreSQL remains the authoritative order state.

12. **Why operational metrics are not a financial source of truth.** Counters can miss a crash window, `increase()` is not a ledger, and successful payments are not amounts. Order totals live in PostgreSQL `BIGINT` Toman values.

13. **How dashboards are provisioned automatically.** Grafana mounts the JSON directory and the existing provider. Stable UIDs load into folder OrderFlow. Restarting Grafana reloads the same files. No import click is required.

14. **What happens when Prometheus becomes unavailable.** Grafana panels error or go empty. OrderFlow keeps serving traffic and `/metrics`. PostgreSQL stays the source of truth. Dashboards do not invent healthy zeros for a down scrape.

15. **Which metrics would support production SLOs.** HTTP availability and p95 from `orderflow_http_requests_total` and duration buckets; payment success ratio; fulfillment success ratio; Outbox oldest pending age; DLQ depth; pool waiting requests. Current dashboard thresholds are demonstration values only.

## Actual PromQL queries

### OrderFlow | API Overview (`orderflow-api-overview`)

#### RED KPIs

**Requests / sec** (stat)

```promql
sum(rate(orderflow_http_requests_total{job=~"$job",instance=~"$instance",process=~"$process",route=~"$route"}[$__rate_interval]))
```

**Requests in period** (stat)

```promql
sum(increase(orderflow_http_requests_total{job=~"$job",instance=~"$instance",process=~"$process",route=~"$route"}[$__range]))
```

**HTTP 5xx %** (stat)

```promql
((sum(increase(orderflow_http_requests_total{job=~"$job",instance=~"$instance",process=~"$process",route=~"$route",status_code=~"5.."}[$__range])) or on() vector(0)) / (sum(increase(orderflow_http_requests_total{job=~"$job",instance=~"$instance",process=~"$process",route=~"$route"}[$__range])) > 0))
```

**HTTP 4xx %** (stat)

```promql
((sum(increase(orderflow_http_requests_total{job=~"$job",instance=~"$instance",process=~"$process",route=~"$route",status_code=~"4.."}[$__range])) or on() vector(0)) / (sum(increase(orderflow_http_requests_total{job=~"$job",instance=~"$instance",process=~"$process",route=~"$route"}[$__range])) > 0))
```

**p95 latency** (stat)

```promql
histogram_quantile(0.95, sum by (le) (increase(orderflow_http_request_duration_seconds_bucket{job=~"$job",instance=~"$instance",process=~"$process",route=~"$route"}[$__range])))
```

**In-flight requests** (stat)

```promql
sum(orderflow_http_requests_in_flight{job=~"$job",instance=~"$instance",process=~"$process",route=~"$route"})
```

#### Traffic and errors

**Request rate** (timeseries)

```promql
sum(rate(orderflow_http_requests_total{job=~"$job",instance=~"$instance",process=~"$process",route=~"$route"}[$__rate_interval]))
```

**Request rate by method** (timeseries)

```promql
sum by (method) (rate(orderflow_http_requests_total{job=~"$job",instance=~"$instance",process=~"$process",route=~"$route"}[$__rate_interval]))
```

**Request rate by route** (timeseries)

```promql
sum by (route) (rate(orderflow_http_requests_total{job=~"$job",instance=~"$instance",process=~"$process",route=~"$route"}[$__rate_interval]))
```

**HTTP status distribution** (timeseries)

```promql
sum by (status_code) (rate(orderflow_http_requests_total{job=~"$job",instance=~"$instance",process=~"$process",route=~"$route"}[$__rate_interval]))
```

**HTTP 4xx and 5xx rates** (timeseries)

```promql
sum(rate(orderflow_http_requests_total{job=~"$job",instance=~"$instance",process=~"$process",route=~"$route",status_code=~"4.."}[$__rate_interval]))
```

```promql
sum(rate(orderflow_http_requests_total{job=~"$job",instance=~"$instance",process=~"$process",route=~"$route",status_code=~"5.."}[$__rate_interval]))
```

**Aborted requests** (timeseries)

```promql
sum(rate(orderflow_http_requests_total{job=~"$job",instance=~"$instance",process=~"$process",route=~"$route",status_code="499"}[$__rate_interval]))
```

#### Latency

**Request latency percentiles** (timeseries)

```promql
histogram_quantile(0.50, sum by (le) (rate(orderflow_http_request_duration_seconds_bucket{job=~"$job",instance=~"$instance",process=~"$process",route=~"$route"}[$__rate_interval])))
```

```promql
histogram_quantile(0.95, sum by (le) (rate(orderflow_http_request_duration_seconds_bucket{job=~"$job",instance=~"$instance",process=~"$process",route=~"$route"}[$__rate_interval])))
```

```promql
histogram_quantile(0.99, sum by (le) (rate(orderflow_http_request_duration_seconds_bucket{job=~"$job",instance=~"$instance",process=~"$process",route=~"$route"}[$__rate_interval])))
```

**p95 latency by route** (timeseries)

```promql
histogram_quantile(0.95, sum by (route, le) (rate(orderflow_http_request_duration_seconds_bucket{job=~"$job",instance=~"$instance",process=~"$process",route=~"$route"}[$__rate_interval])))
```

**HTTP duration heatmap** (heatmap)

```promql
sum by (le) (increase(orderflow_http_request_duration_seconds_bucket{job=~"$job",instance=~"$instance",process=~"$process",route=~"$route"}[$__rate_interval]))
```

**Slowest endpoints by p95** (table)

```promql
topk(10, histogram_quantile(0.95, sum by (route, le) (increase(orderflow_http_request_duration_seconds_bucket{job=~"$job",instance=~"$instance",process=~"$process",route=~"$route"}[$__range]))) and on (route) (sum by (route) (increase(orderflow_http_request_duration_seconds_count{job=~"$job",instance=~"$instance",process=~"$process",route=~"$route"}[$__range])) > 0))
```

#### Endpoint breakdown

**Endpoint RED breakdown** (table)

```promql
sum by (route) (rate(orderflow_http_requests_total{job=~"$job",instance=~"$instance",process=~"$process",route=~"$route"}[$__rate_interval])) and on (route) (sum by (route) (increase(orderflow_http_requests_total{job=~"$job",instance=~"$instance",process=~"$process",route=~"$route"}[$__range])) > 0)
```

```promql
sum by (route) (increase(orderflow_http_requests_total{job=~"$job",instance=~"$instance",process=~"$process",route=~"$route"}[$__range])) and on (route) (sum by (route) (increase(orderflow_http_requests_total{job=~"$job",instance=~"$instance",process=~"$process",route=~"$route"}[$__range])) > 0)
```

```promql
((((sum by (route) (increase(orderflow_http_requests_total{job=~"$job",instance=~"$instance",process=~"$process",route=~"$route",status_code=~"5.."}[$__range]))) or on(route) (0 * sum by (route) (increase(orderflow_http_requests_total{job=~"$job",instance=~"$instance",process=~"$process",route=~"$route"}[$__range])))) / (sum by (route) (increase(orderflow_http_requests_total{job=~"$job",instance=~"$instance",process=~"$process",route=~"$route"}[$__range])) > 0))) and on (route) (sum by (route) (increase(orderflow_http_requests_total{job=~"$job",instance=~"$instance",process=~"$process",route=~"$route"}[$__range])) > 0)
```

```promql
histogram_quantile(0.95, sum by (route, le) (increase(orderflow_http_request_duration_seconds_bucket{job=~"$job",instance=~"$instance",process=~"$process",route=~"$route"}[$__range]))) and on (route) (sum by (route) (increase(orderflow_http_request_duration_seconds_count{job=~"$job",instance=~"$instance",process=~"$process",route=~"$route"}[$__range])) > 0)
```

```promql
histogram_quantile(0.99, sum by (route, le) (increase(orderflow_http_request_duration_seconds_bucket{job=~"$job",instance=~"$instance",process=~"$process",route=~"$route"}[$__range]))) and on (route) (sum by (route) (increase(orderflow_http_request_duration_seconds_count{job=~"$job",instance=~"$instance",process=~"$process",route=~"$route"}[$__range])) > 0)
```

### OrderFlow | Business Operations (`orderflow-business-operations`)

#### Business KPIs

**Orders created** (stat)

```promql
sum(increase(orderflow_orders_created_total{job=~"$job",instance=~"$instance",process=~"$process"}[$__range]))
```

**Completed transitions** (stat)

```promql
sum(increase(orderflow_order_status_transitions_total{job=~"$job",instance=~"$instance",process=~"$process",to_status="COMPLETED"}[$__range]))
```

**Failed transitions** (stat)

```promql
sum(increase(orderflow_order_status_transitions_total{job=~"$job",instance=~"$instance",process=~"$process",to_status="FAILED"}[$__range]))
```

**Partial failures** (stat)

```promql
sum(increase(orderflow_order_status_transitions_total{job=~"$job",instance=~"$instance",process=~"$process",to_status="PARTIALLY_FAILED"}[$__range]))
```

**Successful payments** (stat)

```promql
sum(increase(orderflow_payment_outcomes_total{job=~"$job",instance=~"$instance",process=~"$process",outcome="succeeded"}[$__range]))
```

**Payment success %** (stat)

```promql
(sum(increase(orderflow_payment_outcomes_total{job=~"$job",instance=~"$instance",process=~"$process",outcome="succeeded"}[$__range])) / (sum(increase(orderflow_payment_outcomes_total{job=~"$job",instance=~"$instance",process=~"$process"}[$__range])) > 0))
```

#### Orders

**Order creation rate** (timeseries)

```promql
sum(rate(orderflow_orders_created_total{job=~"$job",instance=~"$instance",process=~"$process"}[$__rate_interval]))
```

**Order status transitions** (timeseries)

```promql
sum by (from_status, to_status) (rate(orderflow_order_status_transitions_total{job=~"$job",instance=~"$instance",process=~"$process"}[$__rate_interval]))
```

**Completed, failed and partially failed transitions** (timeseries)

```promql
sum(rate(orderflow_order_status_transitions_total{job=~"$job",instance=~"$instance",process=~"$process",to_status="COMPLETED"}[$__rate_interval]))
```

```promql
sum(rate(orderflow_order_status_transitions_total{job=~"$job",instance=~"$instance",process=~"$process",to_status="FAILED"}[$__rate_interval]))
```

```promql
sum(rate(orderflow_order_status_transitions_total{job=~"$job",instance=~"$instance",process=~"$process",to_status="PARTIALLY_FAILED"}[$__rate_interval]))
```

**Cancelled orders** (timeseries)

```promql
sum(rate(orderflow_order_status_transitions_total{job=~"$job",instance=~"$instance",process=~"$process",to_status="CANCELLED"}[$__rate_interval]))
```

**Idempotency outcomes** (timeseries)

```promql
sum by (outcome) (rate(orderflow_order_idempotency_requests_total{job=~"$job",instance=~"$instance",process=~"$process"}[$__rate_interval]))
```

**End-to-end processing duration** (timeseries)

```promql
histogram_quantile(0.50, sum by (le) (rate(orderflow_order_end_to_end_duration_seconds_bucket{job=~"$job",instance=~"$instance",process=~"$process"}[$__rate_interval])))
```

```promql
histogram_quantile(0.95, sum by (le) (rate(orderflow_order_end_to_end_duration_seconds_bucket{job=~"$job",instance=~"$instance",process=~"$process"}[$__rate_interval])))
```

```promql
histogram_quantile(0.99, sum by (le) (rate(orderflow_order_end_to_end_duration_seconds_bucket{job=~"$job",instance=~"$instance",process=~"$process"}[$__rate_interval])))
```

#### Payments

**Payment attempts** (timeseries)

```promql
sum(rate(orderflow_payment_attempts_total{job=~"$job",instance=~"$instance",process=~"$process"}[$__rate_interval]))
```

**Successful payments** (timeseries)

```promql
sum(rate(orderflow_payment_outcomes_total{job=~"$job",instance=~"$instance",process=~"$process",outcome="succeeded"}[$__rate_interval]))
```

**Failed payments** (timeseries)

```promql
sum(rate(orderflow_payment_outcomes_total{job=~"$job",instance=~"$instance",process=~"$process",outcome="failed"}[$__rate_interval]))
```

**Payment timeouts** (timeseries)

```promql
sum(rate(orderflow_payment_outcomes_total{job=~"$job",instance=~"$instance",process=~"$process",outcome="timeout"}[$__rate_interval]))
```

**Payment reconciliation outcomes** (timeseries)

```promql
sum by (outcome) (rate(orderflow_payment_reconciliation_total{job=~"$job",instance=~"$instance",process=~"$process"}[$__rate_interval]))
```

**Payment duration p95** (timeseries)

```promql
histogram_quantile(0.95, sum by (outcome, le) (rate(orderflow_payment_duration_seconds_bucket{job=~"$job",instance=~"$instance",process=~"$process"}[$__rate_interval])))
```

**Payment reconciliation duration p95** (timeseries)

```promql
histogram_quantile(0.95, sum by (outcome, le) (rate(orderflow_payment_reconciliation_duration_seconds_bucket{job=~"$job",instance=~"$instance",process=~"$process"}[$__rate_interval])))
```

**Active payment jobs** (timeseries)

```promql
sum(orderflow_payment_active_jobs{job=~"$job",instance=~"$instance",process=~"$process"})
```

#### Fulfillment

**Fulfillment attempts by product type** (timeseries)

```promql
sum by (product_type) (rate(orderflow_fulfillment_attempts_total{job=~"$job",instance=~"$instance",process=~"$process",product_type=~"$product_type"}[$__rate_interval]))
```

**Fulfillment outcomes** (timeseries)

```promql
sum by (product_type, outcome) (rate(orderflow_fulfillment_outcomes_total{job=~"$job",instance=~"$instance",process=~"$process",product_type=~"$product_type"}[$__rate_interval]))
```

**Digital processing throughput** (timeseries)

```promql
sum(rate(orderflow_fulfillment_outcomes_total{job=~"$job",instance=~"$instance",process=~"$process",product_type="DIGITAL",outcome="success"}[$__rate_interval]))
```

**Subscription processing throughput** (timeseries)

```promql
sum(rate(orderflow_fulfillment_outcomes_total{job=~"$job",instance=~"$instance",process=~"$process",product_type="SUBSCRIPTION",outcome="success"}[$__rate_interval]))
```

**Physical processing throughput** (timeseries)

```promql
sum(rate(orderflow_fulfillment_outcomes_total{job=~"$job",instance=~"$instance",process=~"$process",product_type="PHYSICAL",outcome="success"}[$__rate_interval]))
```

**Fulfillment duration p95 by product type** (timeseries)

```promql
histogram_quantile(0.95, sum by (product_type, le) (rate(orderflow_fulfillment_duration_seconds_bucket{job=~"$job",instance=~"$instance",process=~"$process",product_type=~"$product_type"}[$__rate_interval])))
```

**Insufficient inventory failures** (timeseries)

```promql
sum(rate(orderflow_fulfillment_outcomes_total{job=~"$job",instance=~"$instance",process=~"$process",product_type=~"$product_type",reason="insufficient_inventory"}[$__rate_interval]))
```

**Failure reason distribution** (timeseries)

```promql
sum by (reason) (rate(orderflow_fulfillment_outcomes_total{job=~"$job",instance=~"$instance",process=~"$process",product_type=~"$product_type",outcome!="success"}[$__rate_interval]))
```

**Active fulfillment jobs** (timeseries)

```promql
sum by (product_type) (orderflow_fulfillment_active_jobs{job=~"$job",instance=~"$instance",process=~"$process",product_type=~"$product_type"})
```

**Retry and exhausted retry counts** (timeseries)

```promql
sum(increase(orderflow_retry_scheduled_total{job=~"$job",instance=~"$instance",process=~"$process",product_type=~"$product_type"}[$__rate_interval]))
```

```promql
sum(increase(orderflow_retry_exhausted_total{job=~"$job",instance=~"$instance",process=~"$process",product_type=~"$product_type"}[$__rate_interval]))
```

### OrderFlow | RabbitMQ & Workers (`orderflow-rabbitmq-workers`)

#### Queue and worker KPIs

**Ready messages** (stat)

```promql
sum(rabbitmq_queue_messages_ready{job="rabbitmq-per-object",vhost=~"$vhost",queue=~"$queue",queue=~"orderflow\\.(payment|fulfillment\\.(digital|subscription|physical))(\\.retry|\\.dlq)?",queue!~".*\\.(retry|dlq)$"})
```

**Unacked messages** (stat)

```promql
sum(rabbitmq_queue_messages_unacked{job="rabbitmq-per-object",vhost=~"$vhost",queue=~"$queue",queue=~"orderflow\\.(payment|fulfillment\\.(digital|subscription|physical))(\\.retry|\\.dlq)?"})
```

**DLQ messages** (stat)

```promql
sum(rabbitmq_queue_messages{job="rabbitmq-per-object",vhost=~"$vhost",queue=~"$queue",queue=~"orderflow\\.(payment|fulfillment\\.(digital|subscription|physical))(\\.retry|\\.dlq)?",queue=~".*\\.dlq$"})
```

**Active consumers** (stat)

```promql
sum(rabbitmq_queue_consumers{job="rabbitmq-per-object",vhost=~"$vhost",queue=~"$queue",queue=~"orderflow\\.(payment|fulfillment\\.(digital|subscription|physical))(\\.retry|\\.dlq)?",queue!~".*\\.(retry|dlq)$"})
```

**Processing rate** (stat)

```promql
sum(rate(orderflow_rabbitmq_messages_received_total{job=~"$job",instance=~"$instance",process=~"$process"}[$__rate_interval]))
```

**Oldest Outbox age** (stat)

```promql
max(orderflow_outbox_oldest_pending_age_seconds{job=~"$job"})
```

#### RabbitMQ

**Queue depth by queue** (timeseries)

```promql
rabbitmq_queue_messages{job="rabbitmq-per-object",vhost=~"$vhost",queue=~"$queue",queue=~"orderflow\\.(payment|fulfillment\\.(digital|subscription|physical))(\\.retry|\\.dlq)?"}
```

**Ready messages over time** (timeseries)

```promql
sum by (queue) (rabbitmq_queue_messages_ready{job="rabbitmq-per-object",vhost=~"$vhost",queue=~"$queue",queue=~"orderflow\\.(payment|fulfillment\\.(digital|subscription|physical))(\\.retry|\\.dlq)?"})
```

**Unacknowledged messages over time** (timeseries)

```promql
sum by (queue) (rabbitmq_queue_messages_unacked{job="rabbitmq-per-object",vhost=~"$vhost",queue=~"$queue",queue=~"orderflow\\.(payment|fulfillment\\.(digital|subscription|physical))(\\.retry|\\.dlq)?"})
```

**Consumer count by queue** (timeseries)

```promql
rabbitmq_queue_consumers{job="rabbitmq-per-object",vhost=~"$vhost",queue=~"$queue",queue=~"orderflow\\.(payment|fulfillment\\.(digital|subscription|physical))(\\.retry|\\.dlq)?"}
```

**Message publication rate** (timeseries)

```promql
sum(rate(rabbitmq_queue_exchange_messages_published_total{job="rabbitmq-per-object",vhost=~"$vhost",queue=~"$queue",queue=~"orderflow\\.(payment|fulfillment\\.(digital|subscription|physical))(\\.retry|\\.dlq)?"}[$__rate_interval]))
```

**Message consumption rate** (timeseries)

```promql
sum(rate(rabbitmq_queue_messages_delivered_total{job="rabbitmq-per-object",vhost=~"$vhost",queue=~"$queue",queue=~"orderflow\\.(payment|fulfillment\\.(digital|subscription|physical))(\\.retry|\\.dlq)?"}[$__rate_interval]))
```

**Retry queue depth** (timeseries)

```promql
rabbitmq_queue_messages{job="rabbitmq-per-object",vhost=~"$vhost",queue=~"$queue",queue=~"orderflow\\.(payment|fulfillment\\.(digital|subscription|physical))(\\.retry|\\.dlq)?",queue=~".*\\.retry$"}
```

**DLQ message count by queue** (timeseries)

```promql
rabbitmq_queue_messages{job="rabbitmq-per-object",vhost=~"$vhost",queue=~"$queue",queue=~"orderflow\\.(payment|fulfillment\\.(digital|subscription|physical))(\\.retry|\\.dlq)?",queue=~".*\\.dlq$"}
```

**RabbitMQ scrape status** (stat)

```promql
min(up{job="rabbitmq-per-object"})
```

**App RabbitMQ up** (stat)

```promql
min(orderflow_rabbitmq_connection_up{job=~"$job",instance=~"$instance",process=~"$process"})
```

**Connection timeline** (state-timeline)

```promql
orderflow_rabbitmq_connection_up{job=~"$job",instance=~"$instance",process=~"$process"}
```

#### Worker processing

**Received messages by worker** (timeseries)

```promql
sum by (worker) (rate(orderflow_rabbitmq_messages_received_total{job=~"$job",instance=~"$instance",process=~"$process"}[$__rate_interval]))
```

**ACK rate** (timeseries)

```promql
sum by (worker) (rate(orderflow_rabbitmq_message_dispositions_total{job=~"$job",instance=~"$instance",process=~"$process",disposition="ack"}[$__rate_interval]))
```

**Retry transfer rate** (timeseries)

```promql
sum by (worker) (rate(orderflow_rabbitmq_message_dispositions_total{job=~"$job",instance=~"$instance",process=~"$process",disposition="retry"}[$__rate_interval]))
```

**DLQ transfer rate** (timeseries)

```promql
sum by (worker) (rate(orderflow_rabbitmq_message_dispositions_total{job=~"$job",instance=~"$instance",process=~"$process",disposition="dlq"}[$__rate_interval]))
```

**Requeue rate** (timeseries)

```promql
sum by (worker) (rate(orderflow_rabbitmq_message_dispositions_total{job=~"$job",instance=~"$instance",process=~"$process",disposition="requeue"}[$__rate_interval]))
```

**Duplicate deliveries** (timeseries)

```promql
sum by (worker) (increase(orderflow_rabbitmq_duplicate_messages_total{job=~"$job",instance=~"$instance",process=~"$process"}[$__rate_interval]))
```

**Processing duration p95 by worker** (timeseries)

```promql
histogram_quantile(0.95, sum by (worker, le) (rate(orderflow_rabbitmq_message_processing_duration_seconds_bucket{job=~"$job",instance=~"$instance",process=~"$process"}[$__rate_interval])))
```

**Active payment jobs** (timeseries)

```promql
sum(orderflow_payment_active_jobs{job=~"$job",instance=~"$instance",process=~"$process"})
```

**Active fulfillment jobs by product type** (timeseries)

```promql
sum by (product_type) (orderflow_fulfillment_active_jobs{job=~"$job",instance=~"$instance",process=~"$process"})
```

#### Transactional Outbox

**Pending events** (stat)

```promql
max(orderflow_outbox_events{job=~"$job",status="PENDING"})
```

**Processing events** (stat)

```promql
max(orderflow_outbox_events{job=~"$job",status="PROCESSING"})
```

**Published events** (stat)

```promql
max(orderflow_outbox_events{job=~"$job",status="PUBLISHED"})
```

**Failed events** (stat)

```promql
max(orderflow_outbox_events{job=~"$job",status="FAILED"})
```

**Outbox publication throughput** (timeseries)

```promql
sum by (outcome) (rate(orderflow_outbox_publish_total{job=~"$job",instance=~"$instance",process=~"$process"}[$__rate_interval]))
```

**Outbox publication failures** (timeseries)

```promql
sum(rate(orderflow_outbox_publish_total{job=~"$job",instance=~"$instance",process=~"$process",outcome="failure"}[$__rate_interval]))
```

**Outbox publication latency p95** (timeseries)

```promql
histogram_quantile(0.95, sum by (le, outcome) (rate(orderflow_outbox_publish_duration_seconds_bucket{job=~"$job",instance=~"$instance",process=~"$process"}[$__rate_interval])))
```

**Outbox publication lag p95** (timeseries)

```promql
histogram_quantile(0.95, sum by (le) (rate(orderflow_outbox_publication_lag_seconds_bucket{job=~"$job",instance=~"$instance",process=~"$process"}[$__rate_interval])))
```

**Oldest pending Outbox age** (timeseries)

```promql
max(orderflow_outbox_oldest_pending_age_seconds{job=~"$job"})
```

**Outbox snapshot success** (stat)

```promql
min(orderflow_metrics_snapshot_success{job=~"$job"})
```

**Outbox snapshot freshness** (stat)

```promql
time() - max(orderflow_metrics_snapshot_timestamp_seconds{job=~"$job"})
```

#### Recovery and retries

**Recovery runs by type** (timeseries)

```promql
sum by (recovery_type, outcome) (increase(orderflow_recovery_runs_total{job=~"$job",instance=~"$instance",process=~"$process"}[$__rate_interval]))
```

**Recovered items** (timeseries)

```promql
sum by (recovery_type, outcome) (rate(orderflow_recovery_items_total{job=~"$job",instance=~"$instance",process=~"$process"}[$__rate_interval]))
```

**Expired processing leases** (timeseries)

```promql
sum by (recovery_type) (rate(orderflow_expired_leases_total{job=~"$job",instance=~"$instance",process=~"$process"}[$__rate_interval]))
```

**Automatic retries** (timeseries)

```promql
sum by (product_type) (rate(orderflow_retry_scheduled_total{job=~"$job",instance=~"$instance",process=~"$process",trigger="automatic"}[$__rate_interval]))
```

**Manual retries** (timeseries)

```promql
sum by (product_type) (rate(orderflow_retry_scheduled_total{job=~"$job",instance=~"$instance",process=~"$process",trigger="manual"}[$__rate_interval]))
```

**Exhausted retry budgets** (timeseries)

```promql
sum by (trigger, product_type) (rate(orderflow_retry_exhausted_total{job=~"$job",instance=~"$instance",process=~"$process"}[$__rate_interval]))
```

**Recovery duration p95** (timeseries)

```promql
histogram_quantile(0.95, sum by (recovery_type, le) (rate(orderflow_recovery_duration_seconds_bucket{job=~"$job",instance=~"$instance",process=~"$process"}[$__rate_interval])))
```

### OrderFlow | System Resources (`orderflow-system-resources`)

#### Service health

**Targets up** (stat)

```promql
sum(up)
```

**RabbitMQ up** (stat)

```promql
min(orderflow_rabbitmq_connection_up{job=~"$job",instance=~"$instance",process=~"$process"})
```

**Redis up** (stat)

```promql
min(orderflow_redis_connection_up{job=~"$job",instance=~"$instance",process=~"$process"})
```

**Process uptime** (stat)

```promql
min(time() - process_start_time_seconds{job=~"$job",instance=~"$instance",process=~"$process"})
```

**App instances** (stat)

```promql
count(up{job=~"$job",instance=~"$instance",process=~"$process"} == 1)
```

**Prometheus target status** (state-timeline)

```promql
up
```

#### Node.js runtime

**Process CPU usage** (timeseries)

```promql
sum by (process, instance) (rate(process_cpu_seconds_total{job=~"$job",instance=~"$instance",process=~"$process"}[$__rate_interval]))
```

**Resident memory** (timeseries)

```promql
process_resident_memory_bytes{job=~"$job",instance=~"$instance",process=~"$process"}
```

**Heap used** (timeseries)

```promql
nodejs_heap_size_used_bytes{job=~"$job",instance=~"$instance",process=~"$process"}
```

**Heap total** (timeseries)

```promql
nodejs_heap_size_total_bytes{job=~"$job",instance=~"$instance",process=~"$process"}
```

**Heap utilization** (bargauge)

```promql
nodejs_heap_size_used_bytes{job=~"$job",instance=~"$instance",process=~"$process"} / nodejs_heap_size_total_bytes{job=~"$job",instance=~"$instance",process=~"$process"}
```

**Event loop lag** (timeseries)

```promql
nodejs_eventloop_lag_seconds{job=~"$job",instance=~"$instance",process=~"$process"}
```

```promql
nodejs_eventloop_lag_p99_seconds{job=~"$job",instance=~"$instance",process=~"$process"}
```

**Garbage collection duration** (timeseries)

```promql
sum by (process, kind) (rate(nodejs_gc_duration_seconds_sum{job=~"$job",instance=~"$instance",process=~"$process"}[$__rate_interval]))
```

**Active handles and requests** (timeseries)

```promql
nodejs_active_handles_total{job=~"$job",instance=~"$instance",process=~"$process"}
```

```promql
nodejs_active_requests_total{job=~"$job",instance=~"$instance",process=~"$process"}
```

**Process restarts** (timeseries)

```promql
changes(process_start_time_seconds{job=~"$job",instance=~"$instance",process=~"$process"}[$__range])
```

#### PostgreSQL connection pool

**Pool connections by process** (timeseries)

```promql
orderflow_postgres_pool_connections{job=~"$job",instance=~"$instance",process=~"$process"}
```

```promql
orderflow_postgres_pool_active_connections{job=~"$job",instance=~"$instance",process=~"$process"}
```

```promql
orderflow_postgres_pool_idle_connections{job=~"$job",instance=~"$instance",process=~"$process"}
```

**Waiting requests** (stat)

```promql
sum(orderflow_postgres_pool_waiting_requests{job=~"$job",instance=~"$instance",process=~"$process"})
```

**Pool capacity** (stat)

```promql
sum(orderflow_postgres_pool_max_connections{job=~"$job",instance=~"$instance",process=~"$process"})
```

**Pool utilization** (stat)

```promql
max(orderflow_postgres_pool_active_connections{job=~"$job",instance=~"$instance",process=~"$process"} / orderflow_postgres_pool_max_connections{job=~"$job",instance=~"$instance",process=~"$process"})
```

**Idle connections** (stat)

```promql
sum(orderflow_postgres_pool_idle_connections{job=~"$job",instance=~"$instance",process=~"$process"})
```

**Connection saturation by process** (bargauge)

```promql
orderflow_postgres_pool_active_connections{job=~"$job",instance=~"$instance",process=~"$process"} / orderflow_postgres_pool_max_connections{job=~"$job",instance=~"$instance",process=~"$process"}
```

#### Redis

**Redis connection status** (stat)

```promql
min(orderflow_redis_connection_up{job=~"$job",instance=~"$instance",process=~"$process"})
```

**Redis operation throughput** (timeseries)

```promql
sum by (operation, outcome) (rate(orderflow_redis_operations_total{job=~"$job",instance=~"$instance",process=~"$process"}[$__rate_interval]))
```

**Redis operation failures** (timeseries)

```promql
sum by (operation) (rate(orderflow_redis_operations_total{job=~"$job",instance=~"$instance",process=~"$process",outcome="failure"}[$__rate_interval]))
```

**Redis operation duration p95** (timeseries)

```promql
histogram_quantile(0.95, sum by (operation, le) (rate(orderflow_redis_operation_duration_seconds_bucket{job=~"$job",instance=~"$instance",process=~"$process"}[$__rate_interval])))
```

**Cache hits and misses** (timeseries)

```promql
sum(rate(orderflow_cache_requests_total{job=~"$job",instance=~"$instance",process=~"$process",result="hit"}[$__rate_interval]))
```

```promql
sum(rate(orderflow_cache_requests_total{job=~"$job",instance=~"$instance",process=~"$process",result="miss"}[$__rate_interval]))
```

**Cache hit ratio** (stat)

```promql
(sum(increase(orderflow_cache_requests_total{job=~"$job",instance=~"$instance",process=~"$process",result="hit"}[$__range])) / ((sum(increase(orderflow_cache_requests_total{job=~"$job",instance=~"$instance",process=~"$process",result="hit"}[$__range])) + sum(increase(orderflow_cache_requests_total{job=~"$job",instance=~"$instance",process=~"$process",result="miss"}[$__range]))) > 0))
```

**PostgreSQL fallback count** (timeseries)

```promql
sum(increase(orderflow_cache_requests_total{job=~"$job",instance=~"$instance",process=~"$process",result="fallback"}[$__rate_interval]))
```

**Distributed lock outcomes** (timeseries)

```promql
sum by (outcome) (rate(orderflow_distributed_lock_attempts_total{job=~"$job",instance=~"$instance",process=~"$process"}[$__rate_interval]))
```

**Distributed lock acquisition latency p95** (timeseries)

```promql
histogram_quantile(0.95, sum by (outcome, le) (rate(orderflow_distributed_lock_acquisition_duration_seconds_bucket{job=~"$job",instance=~"$instance",process=~"$process"}[$__rate_interval])))
```

#### Monitoring health

**Prometheus target availability** (timeseries)

```promql
up
```

**Scrape duration** (timeseries)

```promql
scrape_duration_seconds{job=~"$job|prometheus|rabbitmq|rabbitmq-per-object"}
```

**Scrape sample count** (timeseries)

```promql
scrape_samples_scraped{job=~"$job|prometheus|rabbitmq|rabbitmq-per-object"}
```

**Outbox snapshot freshness** (timeseries)

```promql
time() - max(orderflow_metrics_snapshot_timestamp_seconds{job=~"$job"})
```
