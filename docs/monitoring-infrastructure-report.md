# OrderFlow monitoring infrastructure report

> **Historical Phase 1 report (31 December 2026).** This file preserves the measurements and scope of the Phase 1 monitoring infrastructure. At the end of Phase 1, application metrics, tracing instrumentation and application dashboards did not yet exist; Phases 2–4 later added `prom-client` metrics, OpenTelemetry tracing and four Grafana dashboards (see [`application-metrics-report.md`](application-metrics-report.md), [`distributed-tracing-report.md`](distributed-tracing-report.md) and [`grafana-dashboards-report.md`](grafana-dashboards-report.md)). The current technical design is in [`architecture.md`](architecture.md) and setup is in [`../README.md`](../README.md).

This report records the Phase 1 monitoring and observability infrastructure added on 31 December 2026. Every status below comes from the files that were created and from commands that were actually run against the local Docker stack at that time.

## Architecture

Monitoring runs as a separate Compose project. It joins the single shared external `orderflow-network` and does not start PostgreSQL, Redis, RabbitMQ, the API, workers, or the frontend.

```mermaid
flowchart LR
  subgraph host["Host 127.0.0.1"]
    PromUI["Prometheus UI :9090"]
    GrafUI["Grafana UI :3002"]
    JaegerUI["Jaeger UI :16686"]
    OtlpGrpc["OTLP gRPC :4317"]
    OtlpHttp["OTLP HTTP :4318"]
  end

  subgraph net["orderflow-network"]
    Prometheus["orderflow-prometheus"]
    Grafana["orderflow-grafana"]
    Collector["orderflow-otel-collector"]
    Jaeger["orderflow-jaeger"]
    RabbitMQ["orderflow-rabbitmq<br/>alias rabbitmq:15692"]
  end

  PromUI --> Prometheus
  GrafUI --> Grafana
  JaegerUI --> Jaeger
  OtlpGrpc --> Collector
  OtlpHttp --> Collector

  Prometheus -->|"scrape /metrics"| Prometheus
  Prometheus -->|"scrape /metrics and /metrics/per-object"| RabbitMQ
  Grafana -->|"PromQL"| Prometheus
  Grafana -->|"Jaeger query API"| Jaeger
  Collector -->|"OTLP gRPC jaeger:4317"| Jaeger
```

Application processes can keep running when this stack is stopped. `infra:up` and `dev:all` do not start monitoring.

## Directory structure

Current `deploy/monitoring/` layout (later phases added the dashboard JSON files, Docker and legacy local Prometheus files, and the runtime file-SD directory):

```text
deploy/monitoring/
├── docker-compose.yml
├── prometheus/
│   ├── prometheus.yml             # current local config: file_sd_configs for targets/*.json
│   ├── prometheus.docker.yml      # split Docker application stack
│   ├── prometheus.local-physical.yml  # legacy static local example (not current local default)
│   └── targets/                   # runtime JSON registrations (*.json ignored by git)
├── grafana/
│   ├── dashboards/
│   │   ├── api-overview.json
│   │   ├── rabbitmq-workers.json
│   │   ├── business-operations.json
│   │   └── system-resources.json
│   └── provisioning/
│       ├── dashboards/dashboards.yml
│       └── datasources/datasources.yml
└── otel/
    └── config.yaml
```

Phase 1 initially created only `docker-compose.yml`, `prometheus/prometheus.yml`, `grafana/dashboards/.gitkeep`, the two provisioning files, `otel/config.yaml` and this report. Later work replaced the Phase 2 fixed local metrics ports with dynamic local ports, and the current local Prometheus configuration uses `file_sd_configs` over `targets/*.json`; Phase 3 added tracing instrumentation and Phase 4 replaced `.gitkeep` with the four dashboard JSON files.

## Docker image versions

| Service | Image | Why this tag was selected |
| --- | --- | --- |
| Prometheus | `prom/prometheus:v3.17.0` | Current stable Prometheus 3 release on 31 December 2026. The tag exists on Docker Hub and includes BusyBox `wget`, so a real `/-/healthy` check works. |
| Grafana | `grafana/grafana:13.4.1` | Current stable Grafana 13 patch on that date. The Jaeger data source is preinstalled. |
| OpenTelemetry Collector | `otel/opentelemetry-collector:0.167.0` | Current stable core Collector. The core distribution already contains the OTLP receiver, memory limiter, batch processor, and OTLP gRPC exporter. Contrib was not required. |
| Jaeger | `jaegertracing/jaeger:2.20.0` | Jaeger 2 all-in-one with default in-memory storage and native OTLP. Grafana's Jaeger data source still calls the v1 query API (`/api/services`, `/api/traces`). Jaeger 2.21 and later removed those v1 endpoints, and the Grafana plugin health check then failed in public reports. 2.20.0 is the last Jaeger 2 line that keeps the v1 API Grafana 13.4.1 uses. Jaeger 2.23.0 exists, but it is not compatible with that data source today. |

All four tags were confirmed on Docker Hub before they were pulled.

## Service responsibilities

| Container | Responsibility |
| --- | --- |
| `orderflow-prometheus` | Pulls metrics every 15 seconds, evaluates rules every 15 seconds, and keeps samples for 15 days. |
| `orderflow-grafana` | Serves the dashboard UI, provisions Prometheus and Jaeger, and creates the `OrderFlow` folder. |
| `orderflow-otel-collector` | Accepts OTLP traces on gRPC 4317 and HTTP 4318, limits memory, batches spans, and exports them to Jaeger. |
| `orderflow-jaeger` | Receives OTLP on the internal network, stores traces in memory, and serves the query UI on 16686. |

Jaeger OTLP ports 4317 and 4318 are not published to the host. The host OTLP ports belong to the Collector. RabbitMQ port 15692 is not published to the host.

## Docker networking and service discovery

All monitoring services attach to the single shared external network `orderflow-network`. The same network is used by the infrastructure and application Compose projects; there is no separate monitoring network. `infra:up`, `app:up` and `monitoring:up` create `orderflow-network` automatically if it is missing. Compose service names become DNS names on that network:

- `prometheus:9090`
- `jaeger:16686` and `jaeger:4317`
- `otel-collector:4317` and `otel-collector:4318`
- `rabbitmq:15692`

The RabbitMQ container already has the network aliases `rabbitmq` and `orderflow-rabbitmq`. Prometheus uses `rabbitmq:15692`. Grafana uses `http://prometheus:9090` and `http://jaeger:16686`. The Collector exports to `jaeger:4317`.

Published ports bind to `INFRA_BIND_ADDRESS`, which defaults to `127.0.0.1`.

## Prometheus pull-based metrics collection

`deploy/monitoring/prometheus/prometheus.yml` sets a 15-second scrape interval and a 15-second evaluation interval. At the end of Phase 1 three jobs were configured:

1. `prometheus` scrapes `localhost:9090/metrics`.
2. `rabbitmq` scrapes `rabbitmq:15692/metrics` for aggregated broker metrics.
3. `rabbitmq-per-object` scrapes `rabbitmq:15692/metrics/per-object` for labelled per-queue metrics.

Later phases added the `orderflow-local` job using file-SD targets in the current local config; the Phase 2 report preserves the earlier static target measurements.

Prometheus initiates every scrape. Targets do not push samples to Prometheus.

The default RabbitMQ `/metrics` endpoint returned aggregated series such as `rabbitmq_queue_messages 159` with no `queue` label. `/metrics/per-object` returned one `rabbitmq_queue_messages` series per queue and vhost. After Prometheus started, this query returned 12 series for vhost `/`:

```text
orderflow.fulfillment.digital
orderflow.fulfillment.digital.dlq
orderflow.fulfillment.digital.retry
orderflow.fulfillment.physical
orderflow.fulfillment.physical.dlq
orderflow.fulfillment.physical.retry
orderflow.fulfillment.subscription
orderflow.fulfillment.subscription.dlq
orderflow.fulfillment.subscription.retry
orderflow.payment
orderflow.payment.dlq
orderflow.payment.retry
```

The DLQ depths matched the live broker: `orderflow.payment.dlq` = 33 and `orderflow.fulfillment.digital.dlq` = 9.

No API or worker metrics endpoints were added in Phase 1. Phase 2 added per-process `/metrics` listeners (dynamic file-SD ports locally, 9100 in Docker), and later phases added tracing and dashboards.

## RabbitMQ metrics integration

The running `orderflow-rabbitmq` container already had `rabbitmq_prometheus` enabled:

```text
[E*] rabbitmq_prometheus  4.4.2
```

`rabbitmq-diagnostics listeners` showed `http/prometheus` on port 15692. The host could not connect to `127.0.0.1:15692`. RabbitMQ Compose, plugins, and the container start time were left unchanged. The broker was not restarted.

## Grafana provisioning

Grafana reads admin credentials from the root `.env` through Compose interpolation:

- `GF_SECURITY_ADMIN_USER`
- `GF_SECURITY_ADMIN_PASSWORD`
- `GF_USERS_ALLOW_SIGN_UP=false`

Provisioning files are mounted read-only:

- `/etc/grafana/provisioning/datasources/datasources.yml`
- `/etc/grafana/provisioning/dashboards/dashboards.yml`
- `/etc/grafana/dashboards`

Provisioned data sources:

| Name | UID | URL | Default |
| --- | --- | --- | --- |
| Prometheus | `prometheus` | `http://prometheus:9090` | yes |
| Jaeger | `jaeger` | `http://jaeger:16686` | no |

The dashboard provider creates the `OrderFlow` folder with UID `orderflow` and loads JSON files from the dashboards directory. In Phase 1 that directory was empty; Phase 4 added the four operational dashboards. Grafana data lives in the named volume `orderflow-grafana-data`.

A signup attempt returned HTTP 401 with `User signup is disabled`.

## OpenTelemetry Collector

`deploy/monitoring/otel/config.yaml` defines one traces pipeline:

- Receiver: OTLP gRPC on `0.0.0.0:4317` and OTLP HTTP on `0.0.0.0:4318`
- Processors: `memory_limiter` then `batch`
- Exporter: `otlp_grpc` to `jaeger:4317` with TLS disabled on the internal network

Collector 0.167.0 logs showed both receivers listening and `Everything is ready. Begin running and processing data.` The older exporter name `otlp` worked, but the Collector logged that the alias is deprecated, so the config uses `otlp_grpc`. The batch processor is also deprecated in this Collector version. It was kept because this phase requires a batch processor, and the synthetic trace still arrived in Jaeger.

The Collector image is distroless, so the Docker health check runs `/otelcol validate --config=/etc/otelcol/config.yaml`. Runtime receiver checks were done from the host and from Jaeger queries.

The backend was not instrumented in Phase 1. The verification trace was a temporary OTLP HTTP POST to `http://127.0.0.1:4318/v1/traces`. Phase 3 later added OpenTelemetry SDK instrumentation to API and worker processes.

## Jaeger trace ingestion and storage

Jaeger 2.20.0 starts with in-memory storage. Logs showed:

- OTLP gRPC on `[::]:4317`
- OTLP HTTP on `[::]:4318`
- Query UI HTTP on `:16686`

The image already sets `JAEGER_LISTEN_HOST=0.0.0.0`, so the Collector can reach Jaeger from another container. No persistent Jaeger volume was added. Recreating the Jaeger container clears stored traces.

## Verification commands and results

Commands run from the repository root:

```bash
docker compose --env-file .env -f deploy/monitoring/docker-compose.yml config
npm run monitoring:up
npm run monitoring:status
```

`monitoring:config` rendered the monitoring Compose project, the four pinned images, host binds on `127.0.0.1`, the shared external `orderflow-network`, and the two named volumes.

After `monitoring:up`, `monitoring:ps` showed:

| Container | Image | Status | Ports |
| --- | --- | --- | --- |
| `orderflow-prometheus` | `prom/prometheus:v3.17.0` | healthy | `127.0.0.1:9090->9090` |
| `orderflow-grafana` | `grafana/grafana:13.4.1` | healthy | `127.0.0.1:3002->3000` |
| `orderflow-otel-collector` | `otel/opentelemetry-collector:0.167.0` | healthy | `127.0.0.1:4317-4318->4317-4318` |
| `orderflow-jaeger` | `jaegertracing/jaeger:2.20.0` | healthy | `127.0.0.1:16686->16686` |

Observed results:

| Check | Result |
| --- | --- |
| Prometheus `/-/healthy` and `/-/ready` | HTTP 200 |
| Prometheus config load | 15s scrape and evaluation intervals present |
| Prometheus self-scrape | target `up`, `up{job="prometheus"}` = 1 |
| RabbitMQ targets | `rabbitmq` UP, `rabbitmq-per-object` UP |
| Per-queue metrics | `count(rabbitmq_queue_messages{vhost="/"})` = 12 |
| Host `127.0.0.1:15692` | connection refused |
| Grafana `/api/health` | HTTP 200, version 13.4.1, database ok |
| Grafana Prometheus data source health | `Successfully queried the Prometheus API.` status `OK` |
| Grafana Jaeger data source health | `Data source is working` status `OK` |
| Grafana folder | `OrderFlow` provisioned |
| Jaeger UI | HTTP 200 |
| Collector config validate | exit 0 |
| Collector receivers | logs show 4317 and 4318 listening; host ports open |
| Jaeger OTLP | logs show 4317 and 4318 listening on all interfaces |
| Browser | Prometheus targets page showed all three jobs UP; Grafana listed Prometheus as default and Jaeger; Jaeger UI opened the synthetic trace |
| Backend `/api/v1/health/live` | HTTP 200 |
| Backend `/api/v1/health/ready` | HTTP 200, postgres/redis/rabbitmq up |
| Frontend `http://localhost:3001/login` | HTTP 200 |
| Application processes | `--all`, `--worker-physical`, and the Next.js dashboard stayed running |
| Data-store containers | PostgreSQL, Redis, and RabbitMQ stayed healthy and were not restarted |

UI URLs checked:

- http://localhost:9090
- http://localhost:9090/targets
- http://localhost:3002
- http://localhost:16686

Independent stop and restart:

```bash
npm run monitoring:down
npm run monitoring:up
```

While monitoring was down, ports 9090, 3002, 16686, 4317, and 4318 were closed. `/health/live`, `/health/ready`, and the frontend still returned HTTP 200. Volumes `orderflow-prometheus-data` and `orderflow-grafana-data` remained. After restart, Prometheus still returned historical `up{job="rabbitmq-per-object"}` samples from before the stop, including timestamps earlier than the restart. Grafana still had both data sources and the `OrderFlow` folder. Jaeger no longer listed `orderflow-monitoring-verify`, which is expected for in-memory storage.

A later synthetic trace was sent after that restart so the running Jaeger process again contained a verification span.

## Synthetic trace verification

A temporary OTLP HTTP payload was posted to the Collector. No backend SDK or persistent test instrumentation was added.

First successful path, before the Collector exporter rename:

- HTTP 200 from `POST /v1/traces`
- Jaeger service list included `orderflow-monitoring-verify`
- Trace ID `a1b2c3d4e5f60718293a4b5c6d7e8f90`
- Span `synthetic-collector-to-jaeger`
- Grafana Jaeger proxy search returned the same trace ID

Second successful path, after switching the exporter to `otlp_grpc`:

- Trace ID `b2c3d4e5f60718293a4b5c6d7e8f9012`
- Span `synthetic-collector-to-jaeger-otlp-grpc`
- Jaeger UI displayed that trace with one span and duration 1.2s

After the independent monitoring restart, a third trace was accepted:

- Trace ID `c3d4e5f60718293a4b5c6d7e8f901234`
- Span `synthetic-after-monitoring-restart`
- Jaeger query by ID returned the span

These traces prove Collector-to-Jaeger delivery. They do not mean the OrderFlow API or workers emitted spans in Phase 1; application tracing was added in Phase 3.

## Configuration decisions and trade-offs

- Monitoring is a separate Compose project so it can start and stop without touching application or data-store containers.
- The root `.env` is reused. No monitoring `.env` was created.
- RabbitMQ was left unchanged because the Prometheus plugin was already enabled.
- Two RabbitMQ scrape jobs keep aggregated broker metrics and per-queue metrics.
- Jaeger 2.20.0 was chosen for Grafana compatibility, not because it is the newest Jaeger tag.
- Jaeger storage is in-memory. That is enough for this demonstration and avoids Elasticsearch or Badger.
- Persistent volumes were added only for Prometheus and Grafana.
- The core Collector image was used instead of Contrib.
- Application dashboards, Alertmanager, Loki, and extra exporters were omitted in Phase 1; dashboards were added in Phase 4.
- Grafana 13 may download optional plugin updates into its volume on first start. That behavior comes from the Grafana image, not from OrderFlow configuration.

## Remaining limitations

- ~~The API and workers do not expose Prometheus metrics.~~ Superseded by Phase 2 application metrics (current local discovery uses dynamic file-SD targets; Docker uses port 9100).
- ~~The API and workers do not emit OpenTelemetry traces.~~ Superseded by Phase 3 tracing.
- ~~Grafana has no OrderFlow application dashboards yet.~~ Superseded by Phase 4, which provisions four dashboards.
- Jaeger traces disappear when the Jaeger container is recreated.
- Collector 0.167.0 warns that the batch processor is deprecated.
- Grafana's Jaeger data source is pinned to Jaeger 2.20.x until the plugin fully supports Jaeger query API v3.
- There is no alerting, log aggregation, or long-term metrics remote write.
- Monitoring ports are bound to localhost by default.

Application metrics, tracing and dashboards were delivered in later phases; their dated measurements are in the linked Phase 2–4 reports.

## Modified and created files

Created:

- `deploy/monitoring/docker-compose.yml`
- `deploy/monitoring/prometheus/prometheus.yml`
- `deploy/monitoring/grafana/dashboards/.gitkeep`
- `deploy/monitoring/grafana/provisioning/dashboards/dashboards.yml`
- `deploy/monitoring/grafana/provisioning/datasources/datasources.yml`
- `deploy/monitoring/otel/config.yaml`
- `docs/monitoring-infrastructure-report.md`

Modified:

- `.env.example`
- `.env` (local only, not committed)
- `package.json`
- `README.md`

Not modified:

- Backend source and `backend/package.json`
- Frontend source
- RabbitMQ Compose and plugins
- Application Docker Compose
- Database schema and migrations

## Interview topics

### 1. Why monitoring infrastructure is separated from application infrastructure

OrderFlow already splits data stores, application containers, and local processes. Monitoring is another lifecycle. Prometheus, Grafana, the Collector, and Jaeger can be started with `npm run monitoring:up` and stopped with `npm run monitoring:down` without stopping the API, workers, frontend, PostgreSQL, Redis, or RabbitMQ. That was verified: while monitoring was down, `/health/live` and `/health/ready` stayed HTTP 200. Separate Compose files also keep image upgrades, volumes, and ports for observability from changing the runtime that processes orders.

### 2. How Prometheus collects metrics

Prometheus pulls. Every 15 seconds it issues HTTP GET requests to configured targets. In this phase those targets are Prometheus itself and RabbitMQ on `rabbitmq:15692`. Each successful scrape stores timestamped samples in the local TSDB. If a target is down, Prometheus records `up=0` for that scrape. RabbitMQ does not push metrics to Prometheus.

### 3. How Grafana queries Prometheus

Grafana does not scrape RabbitMQ. The provisioned Prometheus data source uses proxy access to `http://prometheus:9090`. When a user or API asks Grafana for a metric, Grafana sends a PromQL query to Prometheus and renders the returned samples. The data source health check confirmed that path with `Successfully queried the Prometheus API.`

### 4. Why OpenTelemetry Collector is used

The Collector is the single OTLP ingress for later application instrumentation. Applications can send traces to one local endpoint. The Collector can then batch, limit memory, and export to Jaeger without each process knowing Jaeger's address. In this phase the Collector already accepted a synthetic OTLP HTTP trace and delivered it to Jaeger. The backend does not talk to the Collector yet.

### 5. The difference between OpenTelemetry and Jaeger

OpenTelemetry is the vendor-neutral instrumentation and transport standard. The Collector implements that standard: OTLP receivers, processors, and exporters. Jaeger is the tracing backend used here. It stores traces and provides a query UI. OpenTelemetry does not replace Jaeger, and Jaeger does not replace application instrumentation.

### 6. The difference between pull-based metrics and push-based traces

Prometheus metrics are pull-based. Prometheus decides when to scrape a target. Traces are push-based. A client sends spans to the Collector over OTLP, and the Collector pushes them to Jaeger. Metrics collection can succeed even if no application is currently sending traces. Trace collection needs a sender. The synthetic verification used that push path.

### 7. What happens when monitoring services become unavailable

OrderFlow continues to accept HTTP traffic, talk to PostgreSQL, Redis, and RabbitMQ, and run workers. Health endpoints do not depend on Prometheus, Grafana, the Collector, or Jaeger. What stops is observation: new scrapes, dashboards, and trace ingestion. After monitoring is started again, Prometheus resumes scraping. Grafana reloads provisioned data sources from disk and persisted state from its volume. Jaeger starts empty because its storage is in memory.

### 8. Why persistent volumes are required for Prometheus and Grafana

Prometheus stores the TSDB under `/prometheus`. Without `orderflow-prometheus-data`, every container recreate would drop the 15-day sample history. Grafana stores its SQLite database, users, and plugin state under `/var/lib/grafana`. Without `orderflow-grafana-data`, a recreate would lose local Grafana state. The restart test confirmed both volumes survived `monitoring:down` and that Prometheus still returned samples collected before the stop. Jaeger was intentionally left without a volume for this demonstration.
