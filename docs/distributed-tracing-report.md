# OrderFlow distributed tracing report

> **Historical Phase 3 report (31 December 2026).** This file preserves the Phase 3 tracing implementation, verification and measured trace evidence. At the end of Phase 3, Grafana dashboard JSON had not yet been added; Phase 4 added the four dashboards (see [`grafana-dashboards-report.md`](grafana-dashboards-report.md)). The E2E isolation described in this dated report (`orderflow_e2e`, Redis DB 1) is historical: the current `backend/vitest.config.e2e.ts` and `backend/test/e2e-env.ts` use the shared PostgreSQL `orderflow` database, Redis DB `0`, and disable metrics/tracing by default (`tracing.e2e-spec.ts` enables tracing locally with an in-memory exporter). The local Prometheus restore described near the bottom reflects Phase 3 static targets; current local mode uses dynamic ephemeral ports and file-SD targets, so fixed `host.docker.internal:9100`/`9104` targets and `prometheus.local-physical.yml` are not the current default. Current setup is in [`../README.md`](../README.md) and [`architecture.md`](architecture.md); the measurements below remain historical evidence.

This report describes Phase 3 distributed tracing for OrderFlow, implemented on 31 December 2026 with the OpenTelemetry SDK. Phase 1 monitoring infrastructure and Phase 2 `prom-client` metrics were already in place at that time.

Every runtime status below comes from commands that were actually executed against the local processes, the isolated Docker split deployment used in Phase 3, Jaeger, Grafana and Prometheus. Jaeger in this stack stores traces in memory. Trace IDs listed as visible in this phase were queried after the last Jaeger restart.

## Architecture

Each application process starts one OpenTelemetry SDK. Spans are batched and exported over OTLP HTTP to the existing Collector. The Collector forwards traces to Jaeger over OTLP gRPC. Grafana reads traces through the provisioned Jaeger data source.

```mermaid
flowchart LR
  subgraph processes["OrderFlow processes"]
    All["--all<br/>orderflow-all"]
    Api["--backend<br/>orderflow-api"]
    Pay["payment worker"]
    Dig["digital worker"]
    Sub["subscription worker"]
    Phy["physical worker"]
    Out["outbox worker"]
    Rec["recovery worker"]
  end

  Col["OpenTelemetry Collector<br/>OTLP HTTP :4318"]
  Jae["Jaeger<br/>OTLP gRPC :4317<br/>UI :16686"]
  Graf["Grafana :3002"]
  PG["PostgreSQL"]
  Redis["Redis"]
  RMQ["RabbitMQ"]

  All -->|"OTLP HTTP"| Col
  Api -->|"OTLP HTTP"| Col
  Pay -->|"OTLP HTTP"| Col
  Dig -->|"OTLP HTTP"| Col
  Sub -->|"OTLP HTTP"| Col
  Phy -->|"OTLP HTTP"| Col
  Out -->|"OTLP HTTP"| Col
  Rec -->|"OTLP HTTP"| Col
  Col -->|"OTLP gRPC"| Jae
  Graf -->|"Jaeger API"| Jae
  All --> PG
  All --> Redis
  Out --> PG
  Out --> RMQ
```

`ObserveModule` remains the single observability module. It still configures Pino and `prom-client`. Tracing initialization lives under `backend/src/infrastructure/observe/tracing/` and starts before NestJS loads instrumented libraries.

## Order-processing sequence

A successful mixed order continues one W3C trace from HTTP creation through payment and the three fulfillment workers. The HTTP request span ends when the API returns `PENDING`. Later outbox publication restores the persisted parent context.

```mermaid
sequenceDiagram
  participant Client
  participant API as orderflow-api or orderflow-all
  participant DB as PostgreSQL
  participant Outbox as outbox publisher
  participant MQ as RabbitMQ
  participant Pay as payment worker
  participant Ful as digital / subscription / physical workers

  Client->>API: POST /api/v1/orders
  API->>API: order.create / persist / validate
  API->>DB: order, payment, PAYMENT_REQUESTED outbox + traceContext
  API-->>Client: 201 PENDING
  Outbox->>DB: claim outbox row
  Outbox->>Outbox: extract persisted traceContext
  Outbox->>MQ: payment.requested + traceparent
  MQ->>Pay: consume
  Pay->>Pay: payment.process / claim / charge / finalize
  Pay->>DB: fulfillment outbox events + new traceContext
  Outbox->>MQ: fulfillment.*.requested + traceparent
  MQ->>Ful: consume
  Ful->>Ful: claim, entitlement / subscription / inventory
  Ful->>DB: order.finalize
```

## Created and modified files

Created:

- `backend/src/infrastructure/observe/tracing/tracing.constants.ts`
- `backend/src/infrastructure/observe/tracing/trace-context.ts`
- `backend/src/infrastructure/observe/tracing/tracing.service.ts`
- `backend/src/infrastructure/observe/tracing/tracing.sdk.ts`
- `backend/src/infrastructure/observe/tracing/tracing.bootstrap.ts`
- `backend/src/infrastructure/observe/tracing/tracing.lifecycle.ts`
- `backend/src/infrastructure/observe/tracing/trace-context.spec.ts`
- `backend/src/infrastructure/observe/tracing/tracing.service.spec.ts`
- `backend/src/infrastructure/observe/tracing/tracing.sdk.spec.ts`
- `backend/src/infrastructure/observe/tracing/log-correlation.spec.ts`
- `backend/test/tracing.e2e-spec.ts`
- `docs/distributed-tracing-report.md`

Modified for tracing:

- `backend/package.json`, `backend/package-lock.json`, `backend/Dockerfile`, `backend/src/main.ts`
- `backend/src/infrastructure/observe/observe.module.ts`
- `backend/src/config/configuration.ts`, `env.validation.ts`, `env.validation.spec.ts`
- `backend/src/infrastructure/outbox/services/outbox.service.ts`
- `backend/src/infrastructure/outbox/services/outbox-publisher.service.ts`
- `backend/src/infrastructure/outbox/outbox-message.ts`
- `backend/src/infrastructure/rabbitmq/rabbitmq.producer.ts`
- `backend/src/infrastructure/rabbitmq/rabbitmq.consumer-host.ts`
- orders, cancel, retry, finalization, payments, payment/digital/subscription/physical workers and consumers, physical inventory steps, payment and fulfillment recovery
- `backend/test/e2e-env.ts`, `backend/vitest.config.e2e.ts`
- `.env.example`, local `.env`, `deploy/apps/docker-compose.yml`, `README.md`

No database tables, migrations, queues or workers were added. At the time of Phase 3, existing isolated E2E infrastructure used `orderflow_e2e`, Redis DB 1, and `TRACING_ENABLED=false` except in `tracing.e2e-spec.ts`. The current E2E configuration instead targets shared PostgreSQL `orderflow` and Redis DB `0` with `METRICS_ENABLED=false` and `TRACING_ENABLED=false` by default; see the historical framing at the top and [`../README.md`](../README.md).

## Installed dependencies

Resolved versions from `backend/package-lock.json`:

| Package | Version |
| --- | --- |
| `@opentelemetry/api` | `1.10.0` |
| `@opentelemetry/sdk-node` | `0.303.0` |
| `@opentelemetry/exporter-trace-otlp-http` | `0.303.0` |
| `@opentelemetry/resources` | `3.2.0` |
| `@opentelemetry/sdk-trace` | `3.2.0` |
| `@opentelemetry/instrumentation` | `0.303.0` |
| `@opentelemetry/instrumentation-http` | `0.303.0` |
| `@opentelemetry/instrumentation-express` | `0.75.0` |
| `@opentelemetry/instrumentation-pg` | `0.80.0` |
| `@opentelemetry/instrumentation-ioredis` | `0.75.0` |
| `@opentelemetry/semantic-conventions` | `1.45.0` |
| `@opentelemetry/core` | `3.2.0` |

The complete auto-instrumentation bundle was not installed. `prom-client` remains the metrics implementation. The SDK sets `OTEL_METRICS_EXPORTER=none` and `OTEL_LOGS_EXPORTER=none`. The lockfile was generated so Docker `npm ci` on Node 22 / npm 10 stays reproducible.

## SDK initialization and ESM strategy

NestJS 12 runs as ESM. Auto-instrumentation must wrap `http`, Express, `pg` and `ioredis` before those modules load. Importing the SDK from a NestJS provider is too late.

Startup therefore uses:

1. `node --experimental-loader @opentelemetry/instrumentation/hook.mjs`
2. `--import ./dist/infrastructure/observe/tracing/tracing.bootstrap.js`
3. the existing `dist/main.js` entry point

Local watch scripts pass the standard Node.js loader and bootstrap flags through NestJS CLI. Docker uses the same flags in the image `ENTRYPOINT`. `startTracing()` is idempotent, so `--all` still creates one SDK instance. `main.ts` also calls `startTracing()` as a fallback when a process is started without `--import`. That fallback cannot retrofit auto-instrumentation onto modules that already loaded.

`TracingLifecycle` flushes and shuts the SDK down during NestJS application shutdown. Shutdown is bounded by `OTEL_BSP_EXPORT_TIMEOUT`.

Verified process modes in this phase:

- Local `--all` plus standalone `--worker-physical`
- Docker split: `--backend`, `--worker-payment`, `--worker-digital`, `--worker-subscription`, `--worker-physical`, `--worker-outbox`, `--worker-recovery`

At the end of Phase 3, Jaeger showed `orderflow-all`, `orderflow-worker-physical`, `orderflow-api`, and the Docker worker service names after the split verification.

## Resource attributes

Each process sets:

- `service.name` from the process-mode table in the README
- `service.version` = `0.1.0`
- `service.instance.id` = hostname, PID and a random UUID
- `deployment.environment.name` from `NODE_ENV`
- resource attribute `orderflow.worker.role`

The live mixed local trace `ec53ff50af5283dd25f7e21f2b8a8ad7` carried `service.version=0.1.0`, `deployment.environment.name=development`, resource role `all` on `orderflow-all` and `physical` on `orderflow-worker-physical`. Child spans also set `orderflow.worker.role` to `payment`, `digital`, `subscription`, `outbox` or `physical`.

## Sampling and exporter bounds

Local configuration:

```dotenv
TRACING_ENABLED=true
OTEL_EXPORTER_OTLP_TRACES_ENDPOINT=http://127.0.0.1:4318/v1/traces
OTEL_TRACES_SAMPLER=parentbased_traceidratio
OTEL_TRACES_SAMPLER_ARG=1.0
OTEL_EXPORTER_OTLP_TIMEOUT=5000
OTEL_BSP_MAX_QUEUE_SIZE=2048
OTEL_BSP_MAX_EXPORT_BATCH_SIZE=512
OTEL_BSP_SCHEDULE_DELAY=1000
OTEL_BSP_EXPORT_TIMEOUT=5000
```

Units: sampler arg is a 0..1 ratio; queue and batch sizes are span counts; timeouts and delays are milliseconds. Invalid values fall back to the defaults above. Docker Compose overrides only the traces endpoint.

Production can keep parent-based sampling and lower `OTEL_TRACES_SAMPLER_ARG`, for example `0.1`. Parent-based sampling keeps a sampled parent decision for downstream worker spans.

## Span naming

HTTP server spans are renamed to `METHOD` plus the normalized route template, for example `POST /api/v1/orders` and `GET /api/v1/orders/:id`. Express middleware, router and request-handler layers are ignored so each request produces one server span.

Manual business spans use the catalog below. PostgreSQL spans are renamed to `pg.query:SELECT` and similar verbs. Redis spans use the command name, such as `get`, `set`, `eval` and `evalsha`.

Health checks and `/metrics` are excluded. Outgoing OTLP export requests are excluded.

## Actual span catalog

Observed on live mixed traces:

- `POST /api/v1/orders`
- `order.create`, `order.idempotency.check`, `order.persist`, `order.validate`
- `outbox.publish`
- `rabbitmq.publish payment.requested`
- `rabbitmq.consume orderflow.payment`
- `payment.process`, `payment.claim`, `payment.provider.charge`, `payment.finalize`
- `rabbitmq.publish fulfillment.digital.requested`
- `rabbitmq.publish fulfillment.subscription.requested`
- `rabbitmq.publish fulfillment.physical.requested`
- `rabbitmq.consume orderflow.fulfillment.digital`
- `rabbitmq.consume orderflow.fulfillment.subscription`
- `rabbitmq.consume orderflow.fulfillment.physical`
- `fulfillment.digital.process`, `digital.entitlement.create`
- `fulfillment.subscription.process`, `subscription.activate_or_extend`
- `fulfillment.physical.process`, `inventory.reserve`, `shipment.create`, `inventory.confirm`
- `fulfillment.claim`, `fulfillment.finalize`
- `order.finalize`
- `pg.query:BEGIN|COMMIT|INSERT|SELECT|UPDATE`
- Redis `get`, `set`, `eval`, `evalsha`

Also implemented and observed on other live traces:

- `GET /api/v1/orders/:id`
- `POST /api/v1/orders/:id/retry`, `order.retry.manual`
- `payment.reconcile`, `payment.provider.inquiry`
- `recovery.payment.run`

Implemented in code and covered by unit tests or idle-run design, but not separately live-triggered in this verification pass:

- `order.cancel`
- `recovery.fulfillment.run`
- `recovery.outbox.run`

`order.validate` is a child of `order.persist` because validation and the insert transaction run inside the persist span. That nesting is the current implementation, not the suggested diagram order.

## HTTP context propagation

The HTTP instrumentation extracts a valid incoming W3C `traceparent`. If none exists, the SDK starts a new trace. Sensitive query parameters listed in `SENSITIVE_QUERY_PARAMS` are redacted. Request and response bodies are not recorded.

Live GET polling created independent traces such as `GET /api/v1/orders/:id`. Those traces are expected: each HTTP request is its own operation.

## Transactional Outbox context persistence

In-memory AsyncLocalStorage can follow one Node.js request or consumer callback. It cannot survive process restart, a later Cron tick, or another worker process.

OrderFlow therefore stores a small durable object on the existing outbox JSON payload:

```json
{
  "traceContext": {
    "traceparent": "00-<trace-id>-<span-id>-01"
  }
}
```

`OutboxService.insert()` attaches the current context in the same business transaction. No migration was required. Historical rows without `traceContext` remain valid.

When the publisher claims a row, it extracts the persisted context and starts `outbox.publish` as a child of that durable parent. The original HTTP span has already ended. The published RabbitMQ envelope strips `traceContext` so message identity, payload validation and consumer contracts stay unchanged. Trace context is not used in idempotency hashes, message IDs, ownership tokens or inventory checks.

Live evidence:

- Successful local mixed order `1b6feab3-c803-4f56-9f00-766054127330` kept one trace from HTTP create through physical finalization.
- Historical demonstration order `716c034e-db5a-4b88-8ca4-a4951a3657de` had `traceContext` removed while the payment outbox row was still `PENDING`. HTTP create stayed on trace `222555455c4570e43ce031bff34fc2a2`. Publication started a new root trace `4e6559444dd9a7491d8c7903a638ee19` at `outbox.publish` and completed the order.

## RabbitMQ context propagation

The producer injects `traceparent` and optional `tracestate` into existing headers, preserving other headers. Baggage is stripped. The consumer validates `traceparent`, ignores invalid context, and runs the handler inside the extracted context.

Producer span: `rabbitmq.publish <routing-key>`.  
Consumer span: `rabbitmq.consume <queue>`.

Publisher confirms, mandatory routing, manual ACK, retry queues and DLQs are unchanged. Trace headers do not participate in delivery semantics.

A duplicate payment message republished without trace headers started independent trace `dcbbd3e6489551ed2eece31c3644f9ea`. `payment.process` recorded `payment.outcome=duplicate` and the consumer ACKed.

## Parent-child relationships and span links

Normal causal processing uses parent-child relationships:

```text
POST /api/v1/orders
└── order.create
    ├── order.idempotency.check
    └── order.persist
        └── order.validate
            └── outbox.publish
                └── rabbitmq.publish payment.requested
                    └── rabbitmq.consume orderflow.payment
                        └── payment.process
                            ├── payment.claim
                            ├── payment.provider.charge
                            └── payment.finalize
                                └── outbox.publish
                                    └── rabbitmq.publish fulfillment.*.requested
                                        └── rabbitmq.consume orderflow.fulfillment.*
                                            └── fulfillment.*.process
```

The HTTP span ends when order creation returns. No span stays open for the lifetime of an order.

Recovery, delayed retries, historical messages and header-less duplicates start independent traces. They keep `order.id` / `payment.id` attributes so Jaeger search can still find related work. `withSpan()` accepts span links, but the live traces inspected in this phase contained no `FOLLOWS_FROM` links. Independent traces plus order attributes were sufficient for the demonstration and avoid attaching delayed recovery to a long-finished HTTP trace.

Trade-off: a single mixed-order trace is easy to follow, but recovery and retry appear as separate traces. Searching Jaeger by `order.id` is the correlation method for those later operations.

## Retry and recovery tracing

Manual retry creates a new HTTP trace. Retry outbox rows persist that new context. The original payment/fulfillment trace does not need to remain available.

Live retry of inventory-failed order `049958d1-1814-4554-880e-2e1367a5c628`:

- original failure trace `19f5cacc5601eaa0ad4ecb3a64b269a8`, `fulfillment.outcome=failed`, `fulfillment.failure_reason=insufficient_inventory`, order `FAILED`
- retry trace `41dbc8975cbc6494d4d8e16960b5a04d` from `POST /api/v1/orders/:id/retry` through physical fulfillment, order `COMPLETED`

Payment recovery starts `recovery.payment.run` only when recoverable work exists. Idle Cron ticks do not create empty recovery spans. Live recovery trace `d39538258917a7b8678660ae6f973da1` was a root `recovery.payment.run` with `recovery.type=payment`, `recovery.item_count=1`, `recovery.outcome=reconcile`, then `payment.reconcile` and `payment.finalize` with `payment.outcome=failed` after the simulated timeout inquiry.

Fulfillment recovery and outbox lease recovery are instrumented the same way, but those live spans were not separately triggered in this verification pass.

## Payment and fulfillment outcomes

Business failures keep span status OK and record an outcome attribute:

- payment failure trace `d01bbf7bf83f4d77eaf0ee79f67a8675`: `payment.finalize` `payment.outcome=failed`
- insufficient inventory trace `19f5cacc5601eaa0ad4ecb3a64b269a8`: `fulfillment.physical.process` `fulfillment.outcome=failed`, `fulfillment.failure_reason=insufficient_inventory`
- duplicate trace `dcbbd3e6489551ed2eece31c3644f9ea`: `payment.outcome=duplicate`

Infrastructure exceptions still record an error status. The simulated payment provider was not modified.

## Pino log correlation

When an active valid span exists, the Pino mixin adds `trace_id` and `span_id`. Development pretty-printing appends those fields. Production JSON logs include them as structured fields. If no span is active, no fake IDs are generated.

Verified:

- Local `--all` outbox creation log for mixed order `1b6feab3-c803-4f56-9f00-766054127330` included `trace_id=ec53ff50af5283dd25f7e21f2b8a8ad7`
- Standalone physical worker logs for the same order used the same trace ID
- Docker split JSON logs for payment and outbox publication of order `50a0f1bc-ae0f-4d0e-ad1a-cf57d16a8b4c` used `trace_id=0f7d583de4b4c12a83691bd6b0a2d8a4`

The outbox batch log `Claimed outbox events` has no per-event span, so it has no `trace_id`. Per-event publish and consume logs do.

## Sensitive data protection

The live mixed local trace contained zero matches for `password`, `otp`, `authorization`, `cookie`, `phone`, `email`, `jwt` and `bearer`. PostgreSQL `db.query.text` values were SQL verbs only. Redis statements were command names only.

OTP values remain in the existing simulated Pino logs. They are not copied into spans.

## Collector, Jaeger and Grafana

The existing Collector `0.167.0` and Jaeger `2.20.0` images were reused. Applications export to the Collector, not to Jaeger.

Grafana Jaeger data source `uid=jaeger` proxied:

- local mixed trace `ec53ff50af5283dd25f7e21f2b8a8ad7` with 199 spans
- Docker mixed trace `0f7d583de4b4c12a83691bd6b0a2d8a4` with 203 spans

## Actual Jaeger verification

### Local `--all` plus physical worker

Successful mixed order `1b6feab3-c803-4f56-9f00-766054127330` `COMPLETED`.

- Trace ID: `ec53ff50af5283dd25f7e21f2b8a8ad7`
- Services: `orderflow-all`, `orderflow-worker-physical`
- 199 spans
- Causal path: HTTP create → database transaction → outbox publish → RabbitMQ → payment → digital / subscription / physical fulfillment → `order.finalize` `COMPLETED`
- Parent-child relationships as listed above
- Links: 0

Concurrent digital orders `df4281ed-86de-4149-a791-b28a5bc3c5ba` and `bddf7da4-4c3d-4b04-8004-0a2b36bb6e17` produced distinct traces `4fcca8f180d6ba47bcd50d68413b058f` and `9d177c6f78e09e2f4d2b4de63dcf2357`. Both payments failed by simulation; the traces did not leak into each other.

### Split Docker deployment

Successful mixed order `50a0f1bc-ae0f-4d0e-ad1a-cf57d16a8b4c` `COMPLETED`.

- Trace ID: `0f7d583de4b4c12a83691bd6b0a2d8a4`
- Services: `orderflow-api`, `orderflow-worker-payment`, `orderflow-worker-outbox`, `orderflow-worker-digital`, `orderflow-worker-subscription`, `orderflow-worker-physical`
- 203 spans
- Same causal path across independent processes
- Grafana proxy returned the same trace
- Prometheus Docker targets were all `up`

`orderflow-worker-recovery` did not appear on that successful mixed trace because recovery did not run.

## Monitoring outage verification

Collector stop, isolated from later Jaeger inspection:

- `/api/v1/health/live` and `/ready` stayed 200
- Digital order `bed469c6-9e56-44dd-a713-8103749deadf` committed and reached `COMPLETED`
- No unhandled exporter rejection appeared in the process logs
- After Collector restart, a new digital order `aa53f62d-41e2-4563-9600-7367835254c0` reached `COMPLETED` and produced trace `803373fb4256bc413692f3a18b31e525`

During that short Collector stop, the bounded batch queue later exported the completed order trace `595ebf48c5443a75f824f14147953a97` after the Collector returned. That is not a guarantee. A longer outage, queue saturation, sampling, or process crash can drop spans.

Jaeger stop:

- live/ready stayed 200
- digital order `470d951e-f55a-41f1-8728-d15b7b847cc1` reached `COMPLETED`
- Jaeger restart wiped in-memory traces, as expected

Those outage trace IDs are no longer in Jaeger because Jaeger was later restarted.

## Test results

Executed on 31 December 2026 after the tracing implementation:

- Unit tests: 49 files, 290 tests, all passed
- Isolated E2E tests: 33 files, 179 tests, all passed, including `tracing.e2e-spec.ts`
- Tracing unit coverage includes disabled SDK, single initialization, service names, Collector-unavailable business continuation, invalid/missing context, header injection, outbox attach/strip, concurrent isolation, business-versus-infrastructure span status, and log correlation IDs
- Backend typecheck, Oxlint `--deny-warnings`, and production build succeeded
- Local Prisma schema validation succeeded
- Application, monitoring and infrastructure Compose files validated
- Clean Docker backend image build with `npm ci` succeeded (`added 599 packages`)

The isolated PostgreSQL, Redis and RabbitMQ E2E environments used in Phase 3 were preserved at that time; current E2E configuration is shared (`orderflow`, Redis DB `0`, vhost `/`) as described in the banner above.

## Regression and runtime status (Phase 3 historical)

After Docker verification the Phase 3 local monitoring configuration was restored to its then-current static targets:

- `deploy/monitoring/prometheus/prometheus.yml` at that time scraped `host.docker.internal:9100` and `host.docker.internal:9104` (current local config uses `file_sd_configs` over `deploy/monitoring/prometheus/targets/*.json`; no fixed local ports or `local-physical` overlay are required)
- Phase 3 Prometheus targets: `orderflow-local` `all` and `physical` `up`, plus Prometheus and RabbitMQ
- Custom metric families on `:9100` in the Phase 3 run: 50
- Application tables: 14, plus `_prisma_migrations`
- RabbitMQ application queues: 12
- Phase 3 local API `:3000`, physical metrics `:9104`, frontend `:3001` healthy

No historical DLQ messages were purged or replayed. No volumes were deleted.

## Performance observations

A successful local mixed order produced about 199 spans, of which most were sanitized PostgreSQL verb spans. Redis command spans were limited to operations that already had a parent span. 100% local sampling is appropriate for the interview demonstration and would be too expensive for a busy production deployment.

HTTP order creation still returns after the database transaction. Outbox publication and worker processing happen later and do not keep the HTTP span open. Exporter work is asynchronous and bounded.

## Remaining limitations

- Jaeger storage is in-memory. Restarting Jaeger deletes traces.
- Span links are supported by the helper but were not used on the live traces inspected here.
- `recovery.fulfillment.run` and `recovery.outbox.run` were not separately live-triggered.
- `order.cancel` was not live-traced in this verification pass.
- HTTP auto-instrumentation spans often appear in Jaeger without an explicit OK status even when the request succeeded.
- Queue-saturation drop behavior was bounded in configuration but not load-tested.
- `--experimental-loader` emits a Node.js warning; it is currently required for ESM auto-instrumentation.
- E2E suites other than `tracing.e2e-spec.ts` run with tracing disabled.
- Trace context in historical outbox JSON is demonstration-only durable metadata. It is not a substitute for business correlation IDs.

## Design alternatives and trade-offs

- Durable outbox JSON was chosen over a new tracing table because the payload is already persisted atomically with the business transaction.
- RabbitMQ headers were chosen over putting trace context in the message body so existing consumers and payload validators stay unchanged.
- Manual business spans were preferred over wrapping every helper. PostgreSQL and Redis use library instrumentation with sanitizing hooks.
- Recovery uses a new trace instead of reopening the original HTTP trace. That keeps traces bounded and still searchable by `order.id`.
- Head-based sampling is used because the current Collector pipeline has no tail sampler. Tail sampling could keep error traces at a lower overall rate, at the cost of Collector memory and configuration.

## Interview preparation

1. **What distributed tracing is.** A trace is the timed record of one request or workflow across process boundaries. In OrderFlow, mixed-order trace `0f7d583de4b4c12a83691bd6b0a2d8a4` shows API, outbox, payment and three fulfillment workers as one causal path.

2. **Metrics vs logs vs traces.** Metrics answer how often and how long (`orderflow_payment_outcomes_total`). Logs answer what happened (`Payment succeeded`). Traces answer where time went and which service continued the work.

3. **Trace ID vs span ID.** The trace ID is shared by every span in one causal workflow. Each span has its own span ID. Pino logs print both when a span is active.

4. **Parent span vs child span.** `payment.claim` is a child of `payment.process`. The parent is the surrounding operation; the child is a nested step.

5. **Span links.** A link connects traces without making one the parent of the other. OrderFlow recovery currently starts a new root trace and relies on `order.id` instead of links.

6. **W3C Trace Context.** The standard HTTP and messaging propagation format. OrderFlow propagates `traceparent` and optional `tracestate` only.

7. **What `traceparent` contains.** Version, 32-hex trace ID, 16-hex parent span ID, and flags. Example shape: `00-<trace-id>-<span-id>-01`.

8. **Context propagation across HTTP.** Incoming `traceparent` becomes the parent of `POST /api/v1/orders`. If the header is missing or invalid, OrderFlow starts a new trace.

9. **Context propagation across RabbitMQ.** The outbox publisher injects `traceparent` into message headers. The consumer extracts it before `payment.process` or fulfillment processing.

10. **Why AsyncLocalStorage cannot cross process boundaries.** It is memory inside one Node.js process. The API can finish and exit the request context long before the payment worker runs.

11. **Why Transactional Outbox requires durable trace context.** Publication happens later, possibly in another process. The only reliable place to keep the parent identity is the outbox row committed with the order.

12. **How asynchronous workers continue or link traces.** Workers extract RabbitMQ headers and continue the same trace. Recovery starts a new trace because the original request is already finished.

13. **How retries and recovery jobs are traced.** Manual retry starts from `POST /api/v1/orders/:id/retry` and writes new outbox context. Recovery Cron creates `recovery.payment.run` only when it claims work.

14. **Automatic vs manual instrumentation.** HTTP, Express, PostgreSQL and Redis use library instrumentation. Order creation, payment, fulfillment, outbox and recovery use explicit spans around business boundaries.

15. **Why instrumentation initialization order matters in Node.js ESM.** If `pg` or `ioredis` loads before the SDK, those libraries are not patched. OrderFlow preloads the SDK with `--import` and the ESM loader hook.

16. **Head-based sampling vs tail-based sampling.** Head sampling decides at trace start. Tail sampling waits until the trace finishes and can keep errors. This Collector pipeline uses head sampling.

17. **Why production systems do not always sample 100% of requests.** A mixed order already produces about 200 spans. Full sampling multiplies storage and export cost. Parent-based ratio sampling keeps related worker spans together when a trace is sampled.

18. **Why the OpenTelemetry Collector is used.** It is the telemetry ingress, batches and forwards traces, and keeps applications independent of Jaeger. OrderFlow never exports directly to Jaeger.

19. **How Pino logs correlate with Jaeger traces.** Search Jaeger for the `trace_id` printed on the Pino line. The physical worker log for the mixed order used the same ID as the API create log.

20. **What happens when Collector or Jaeger is unavailable.** Readiness stays healthy and orders still commit. Spans may be delayed or dropped. After the Collector returns, new traces appear again.

21. **How tracing helps identify bottlenecks.** Span duration shows whether time was spent in `payment.provider.charge`, `inventory.reserve`, outbox publication or a PostgreSQL transaction.

22. **Why tracing must not affect transaction correctness.** Export is asynchronous and outside the business transaction. A Collector failure must not roll back an order.

23. **Why business failures and infrastructure errors should be distinguishable.** A declined payment or insufficient inventory is an expected outcome. Marking those spans as infrastructure errors would hide real outages.

24. **How sensitive data is prevented from entering telemetry.** Spans record IDs and outcomes, not bodies, tokens or OTP values. SQL text is reduced to the verb. Redis statements are reduced to the command name. OTP remains only in the existing simulated logs.
