# OrderFlow pre-submission hardening report

This report records the hardening work completed after the pre-submission technical audit. It is written for a Senior Backend Engineer interview: every status, code snippet, test result, and limitation below comes from the implementation and verification run on 31 December 2026.

> **Historical hardening report (31 December 2026).** Later phases supersede several statements below. The P2-10 E2E isolation (`orderflow_e2e`, Redis DB `1`, isolated vhost) was the setup at that time; current `backend/vitest.config.e2e.ts` and `backend/test/e2e-env.ts` use shared PostgreSQL `orderflow`, Redis DB `0`, vhost `/`, and disable metrics/tracing by default. P3-9 and P3-10 deferred metrics/tracing and worker metrics; those were implemented in later phases (see [`application-metrics-report.md`](application-metrics-report.md), [`distributed-tracing-report.md`](distributed-tracing-report.md) and [`grafana-dashboards-report.md`](grafana-dashboards-report.md)). The live multi-process cache-stampede test and Docker OTP verification noted as remaining limitations were subsequently executed in [`final-reliability-verification.md`](final-reliability-verification.md). At the time of this report, `--all` did not include physical consumption; current `--all` starts the physical consumer too, with physical recovery gated by `PHYSICAL_RECOVERY_ENABLED`. Counts and results below remain the measurements from the hardening run; current setup is in [`../README.md`](../README.md) and [`architecture.md`](architecture.md).

Scope decisions that override conflicting audit recommendations:

- Shared authenticated dashboard access is intentional. Authorization, RBAC, ownership checks, and multi-tenancy were not added.
- Simulated OTP codes remain visible in application logs. No SMS provider was integrated.
- JWT token versions remain in Redis. No `token_version` column, cookie session, refresh token, or session table was added.
- JWT Bearer authentication and `localStorage` remain unchanged.

Verified counts after the work:

- Application tables: 14, plus `_prisma_migrations`.
- RabbitMQ queues: 12.
- Worker types: 6 (`payment`, `digital`, `subscription`, `physical`, `outbox`, `recovery`).
- Unit tests: 39 files, 254 tests, all passed.
- Isolated E2E tests: 28 files, 162 tests, all passed.

---

## P1-1 Digital fulfillment lock-order inversion

### Finding

- Original audit ID: P1-1
- Original problem: Digital fulfillment inserted a `digital_entitlements` row before locking Order → Payment → Order Item. The insert takes a foreign-key `KEY SHARE` lock on `order_items`. Recovery and other workers lock Order → Payment → Order Item with `FOR UPDATE`. Concurrent digital completion and recovery could deadlock.
- Root cause: `DigitalWorkerService.executeClaimed` called `DigitalService.createEntitlement` and only then `FulfillmentService.completeOwnedItem`, which acquired the parent locks.
- Severity: P1
- Status: FIXED

### Implementation

Files and functions:

- `backend/src/modules/digital/digital-worker.service.ts`: `executeClaimed`, `completeClaimedWithRetry`
- `backend/src/common/prisma-errors.ts`: `isTransientDatabaseConflict`

Previous implementation created the entitlement first, then completed the owned item.

New implementation acquires the documented lock order, validates the processing token and lease, then creates the entitlement and completes the item in the same transaction:

```339:363:backend/src/modules/digital/digital-worker.service.ts
        return await this.prisma.$transaction(async (tx) => {
          const locked = await this.fulfillment.lockOrderPaymentAndItem(tx, claimed.orderId, claimed.id);
          if (
            !locked ||
            !locked.leaseValid ||
            locked.item.status !== OrderItemStatus.PROCESSING ||
            locked.item.processingToken !== claimed.processingToken
          ) {
            throw new OwnershipLostError();
          }
          const created = await this.digital.createEntitlement(tx, {
            orderId: claimed.orderId,
            orderItemId: claimed.id,
          });
          const completed = await this.fulfillment.completeOwnedItem(tx, {
            orderId: claimed.orderId,
            orderItemId: claimed.id,
            processingToken: claimed.processingToken,
            consumerName: DIGITAL_FULFILLMENT_CONSUMER_NAME,
            messageId: envelope.messageId,
            correlationId: envelope.correlationId,
            metadata: { entitlementId: created.id, productType: ProductType.DIGITAL },
          });
```

Transient PostgreSQL deadlocks (`P2034`, `40P01`, `40001`) are retried up to three times inside `completeClaimedWithRetry`. If they still fail, `executeClaimed` returns a transport retry and does not call `scheduleOwnedRetry`.

Why this approach: Subscription, Physical, and Recovery already lock Order → Payment → Order Item before fulfillment effects. Matching that order removes the inversion without a new lock manager.

Alternatives considered:

- Catch deadlocks only in recovery. Rejected because the worker would still invert locks.
- Advisory locks. Rejected as an extra mechanism when row locks already exist.

### Concurrency and reliability

- Transaction boundary: entitlement insert, item completion, order finalization, events, and `processed_messages` remain one PostgreSQL transaction.
- Lock order: Order `FOR UPDATE` → Payment `FOR UPDATE` → Order Item `FOR UPDATE`, then entitlement insert.
- Token and lease: completion still requires `processing_token` and `processing_expires_at > NOW()`.
- Deadlock handling: transport retry, not a business attempt increment.
- Remaining failure: a crash after commit and before ACK is still safe because redelivery finds the completed item and entitlement.

### Verification

- Unit: `digital-worker.service.spec.ts` asserts lock acquisition happens before `createEntitlement`, and a simulated `deadlock detected` returns transport retry without `scheduleOwnedRetry`.
- E2E: `fulfillment-postgres.e2e-spec.ts` races recovery and locked digital completion 12 times; one entitlement and `COMPLETED` remained. A second test races `processRequested` with recovery on an expired lease and asserts at most one entitlement.
- Result: those E2E tests passed as part of the 162 passing E2E tests.

### Interview preparation

- Problem: Digital fulfillment locked child rows before parents, while recovery locked parents first.
- Solution: Take the same parent locks first, validate ownership, then insert the entitlement.
- Why correct: PostgreSQL deadlock detection is avoided by a global lock order; uniqueness still prevents duplicate entitlements.
- Question: Why not rely on deadlock retry alone?
- Answer: Retry hides the inversion and can consume latency under concurrency. A consistent lock order makes the conflict unnecessary.
- Question: Why is a deadlock not a business retry?
- Answer: The item did not fail fulfillment. Incrementing attempts would punish a transient database conflict.

---

## P1-2 Simulated OTP codes in logs

### Finding

- Original audit ID: P1-2
- Original problem: Password-reset OTPs are logged in plaintext.
- Root cause: Demonstration delivery writes `Simulated SMS OTP phone=... otp=...`.
- Severity: P1 in the audit; accepted by the assignment scope.
- Status: ACCEPTED

### Implementation

No change to hide the code. Logging remains intentional. Passwords, JWT access tokens, and password hashes are still not logged.

### Verification

Unit tests still read the simulated OTP through `readSimulatedPasswordResetOtp`. Auth E2E still resets a password from that in-process helper.

### Interview preparation

- Problem: Plaintext OTP logs are unsafe for a production SMS flow.
- Solution: Keep them for this demonstration project and document retrieval.
- Why accepted: The assignment needs reviewers to complete forgot-password without an SMS provider.

---

## P1-3 Docker production mode skipped simulated OTP delivery

### Finding

- Original audit ID: P1-3
- Original problem: `sendPasswordResetOtp` returned early when `NODE_ENV=production`. Docker Compose sets `NODE_ENV=production`, so forgot-password stored an OTP that reviewers could not retrieve from logs, and the in-process map was empty.
- Root cause: Simulation was tied to non-production `NODE_ENV`.
- Severity: P1
- Status: FIXED

### Implementation

`AuthService.sendPasswordResetOtp` always stores the simulated code and logs it:

```215:219:backend/src/modules/auth/auth.service.ts
  private sendPasswordResetOtp(phone: string, otp: string): void {
    // Demonstration delivery: the simulated code is logged for local, compiled and Docker runs.
    simulatedPasswordResetOtps.set(phone, otp);
    this.logger.log(`Simulated SMS OTP phone=${phone} otp=${otp}`);
  }
```

Reviewers retrieve the code with:

```bash
# local watch process
# look for: Simulated SMS OTP phone=... otp=......

# Docker
docker compose --env-file .env -f deploy/apps/docker-compose.yml logs backend | grep "Simulated SMS OTP"
```

OTP TTL remains 120 seconds, single-use consumption remains, and the attempt limit remains 5.

### Verification

- Unit test: `still simulates a password-reset OTP when NODE_ENV is production` passed.
- Compiled backend and Docker Compose were not separately executed in this verification run. The code path no longer branches on `NODE_ENV`, so those runtimes use the same function. That compiled/Docker behavior is inferred from the code, not from a fresh Docker OTP request.

### Interview preparation

- Problem: Docker set `NODE_ENV=production`, which disabled the only OTP delivery path.
- Solution: Simulation is a product decision, not an environment decision.
- Question: Why not add a real SMS provider?
- Answer: The assignment scope forbids it. Logging is the documented demonstration channel.

---

## P1-4 Redis JWT invalidation failed open

### Finding

- Original audit ID: P1-4
- Original problem: Token-version reads returned `0` on Redis errors. Password reset ignored Redis `INCR` failures and still returned success.
- Root cause: Auth treated Redis as optional for revocation.
- Severity: P1
- Status: FIXED, with a documented remaining limitation after Redis data loss.

### Implementation

Files:

- `backend/src/modules/auth/auth.service.ts`: `readTokenVersion`, `invalidateSessions`, `resetPassword`
- `backend/src/modules/auth/guards/jwt-auth.guard.ts`
- `deploy/infra/docker-compose.yml`: Redis `--appendonly yes --maxmemory-policy noeviction`

`readTokenVersion` now throws HTTP 503 on Redis errors. The guard rethrows that failure. Reset increments `auth:tokenver:{customerId}` and sets an 8-day expiry. If increment or expiry fails, reset returns HTTP 503 and does not update the password hash.

```221:230:backend/src/modules/auth/auth.service.ts
  private async invalidateSessions(customerId: string): Promise<void> {
    try {
      const key = authTokenVersionKey(customerId);
      await this.redis.client.incr(key);
      // Keep the version at least as long as the longest allowed access token.
      await this.redis.client.expire(key, 8 * 24 * 60 * 60);
    } catch (error) {
      this.logger.warn(`Session invalidation failed after password reset: ${describeError(error)}`);
      throw new ServiceUnavailableException('Password reset is temporarily unavailable');
    }
  }
```

A missing key is still version `0`. Redis-based invalidation does not guarantee revocation after Redis data loss.

### Concurrency and reliability

- Existing revoked tokens remain rejected while Redis still holds the incremented version.
- Redis outage now fails closed for JWT validation and password reset.
- After Redis data loss, previously issued `tv=0` tokens can become valid again. That limitation is documented in README and architecture notes.
- Token-version keys expire after 8 days, which is longer than the maximum JWT lifetime of 7 days.

### Verification

- Unit: Redis `GET` failure throws `ServiceUnavailableException`.
- Unit: Redis `INCR` failure during reset throws 503 and does not call `updatePasswordHash`.
- E2E: successful reset still rejects the previous access token.

### Interview preparation

- Problem: Redis errors were treated as “token version 0”, which revalidated revoked tokens.
- Solution: Fail closed with 503; keep Redis as the version store.
- Question: Why not move token versions to PostgreSQL?
- Answer: The assignment requires Redis token versions. PostgreSQL would be a different session design.
- Question: Does AOF make revocation durable?
- Answer: AOF reduces loss on restart. It does not make Redis the source of truth after a wiped volume. The docs say that explicitly.

---

## P1-5 npm script and README command mismatch

### Finding

- Original audit ID: P1-5
- Original problem: README documented `dev:frontend` and `build:frontend`, while `package.json` only had `dev:frontend-app` and `build:frontend-app`. `dev:all` called the missing `dev:frontend` script.
- Severity: P1
- Status: FIXED

### Implementation

Root `package.json` and the README now use:

- `dev:frontend-app`
- `build:frontend-app`
- `dev:all` → `dev:backend` and `dev:frontend-app`

### Verification

The scripts exist in `package.json`. They were not re-run as a combined `dev:all` process during verification because backend, physical worker, and frontend watch processes were already required to stay running. Frontend typecheck and production build passed through the frontend package scripts.

---

## P1-6 Authentication and password-reset documentation gaps

### Finding

- Original audit ID: P1-6
- Original problem: README described JWT payload as only `sub` and omitted forgot-password, reset-password, Redis token versions, and simulated OTP retrieval.
- Severity: P1
- Status: FIXED

### Implementation

README and `docs/architecture.md` now document signup/login, forgot-password, reset-password, `tv`, Redis invalidation, OTP log retrieval, shared dashboard access, and remaining auth limitations.

---

## P2-1 Dashboard cache stampede

### Finding

- Original audit ID: P2-1
- Original problem: Lock TTL was 10s while aggregation timeout was 15s. Waiters only waited 400ms, then aggregated anyway. A 400ms acquire timeout could leak a late lock.
- Severity: P2
- Status: FIXED

### Implementation

`dashboard.service.ts`:

- `LOCK_TTL_MS = 20_000`, greater than `AGGREGATION_TIMEOUT_MS = 15_000`
- Late acquire releases the lock if the timeout wins
- Waiters poll the cache with 40–80ms jitter for up to 18s
- After waiting, they retry lock acquisition
- Redis failure still falls back to PostgreSQL
- Randomized cache TTL of 60–180s is unchanged

### Verification

Unit test: eight concurrent `getOverview` calls with a shared in-memory lock and cache caused `$transaction` once. Redis-unavailable fallback still aggregates.

This concurrency test uses mocks, not a live Redis stampede. Live multi-process stampede behavior was not measured.

### Interview preparation

- Problem: The lock expired before aggregation finished, so waiters stampeded PostgreSQL.
- Solution: Lock TTL covers aggregation; waiters recheck cache instead of immediately falling through.

---

## P2-2 ACK of PROCESSING deliveries depends on recovery

### Finding

- Original audit ID: P2-2
- Original problem: Consumers ACK a delivery when the item is already `PROCESSING`, including an expired lease. That is safe only if recovery is running.
- Severity: P2
- Status: FIXED as an operational and documentation fix. ACK behavior was preserved.

### Implementation

- Docker Compose already starts `worker-recovery`.
- README and architecture notes now state that split deployments must include `--worker-recovery`.
- ACK is documented as safe because PostgreSQL owns the processing token and lease.
- Infinite nack/requeue was not introduced.

### Verification

Recovery remains registered in `--all` and `--worker-recovery`. After restart, logs showed `Fulfillment recovery started` and `Payment recovery started`.

---

## P2-3 Paid fulfillment items stuck in PENDING

### Finding

- Original audit ID: P2-3
- Original problem: Payment recovery already reclaimed stale `PENDING` payments. Fulfillment recovery only handled expired `PROCESSING` and due `RETRY_PENDING`. A lost RabbitMQ message could leave a paid item `PENDING` forever.
- Severity: P2
- Status: FIXED

### Implementation

`FulfillmentService.listStalePendingFulfillmentItems` and `recoverStalePendingFulfillmentItem`:

- Candidate: paid item, order `PAID` or `PROCESSING`, `updated_at` older than `FULFILLMENT_PENDING_RECOVERY_GRACE_MS` (default 60s), using PostgreSQL `NOW()`.
- Transaction re-locks Order → Payment → Item and revalidates eligibility.
- Skip if an unpublished `PENDING` or `PROCESSING` fulfillment outbox row still exists.
- Insert a replacement outbox event with current `expectedAttempts`. Attempts are not reset.
- After `FULFILLMENT_PENDING_RECOVERY_MAX_OUTBOX_EVENTS` (default 4) fulfillment-requested rows, mark the item `FAILED` with reason `pending fulfillment recovery exhausted` and finalize the order.
- Physical items are included only when physical recovery is enabled.

Exhausted recovery is terminal for automatic processing. Manual retry remains available unless the failure reason is classified as an integrity error. `pending fulfillment recovery exhausted` is not an integrity reason.

### Concurrency and reliability

- Two recovery instances serialize on the item row lock.
- Duplicate scheduling is bounded by unpublished-outbox skip, grace bump of `updated_at`, and the outbox-event cap.
- A delayed original message can still claim the item because `expectedAttempts` is unchanged.

### Verification

E2E tests in `fulfillment-postgres.e2e-spec.ts`:

- stale PENDING listing and duplicate recovery instances created one outbox event
- unpublished outbox skipped a second recovery
- delayed original message still claimed after recovery
- four published outbox rows caused `FAILED` with attempts still `0`

All of those tests passed.

---

## P2-4 Authentication rate limits failed open

### Finding

- Original audit ID: P2-4
- Original problem: Login, signup, forgot-password, and reset-password skipped rate limits when Redis failed.
- Severity: P2
- Status: FIXED

### Implementation

`AuthController.assertRateLimit` and `assertPhoneRateLimit` now throw HTTP 503 when Redis is unavailable. Order creation still fails open.

### Verification

The fail-closed path is implemented in the controller. A live Redis outage E2E was not run, because stopping Redis would also break the development stack. Existing E2E still asserts HTTP 429 when limits are exceeded.

---

## P2-5 OTP consumed before password update

### Finding

- Original audit ID: P2-5
- Original problem: The OTP is deleted before the password hash is written. A later failure can require a new OTP.
- Severity: P2
- Status: ACCEPTED, with documentation. Consume-after-update was rejected because it would allow concurrent OTP reuse.

### Implementation

The Lua consume script still deletes the OTP on success before the password write. Reset now invalidates sessions before updating the password hash, and returns 503 if invalidation fails. README documents that a failed password write after OTP consumption requires a new OTP.

### Interview preparation

- Question: Why not update the password first?
- Answer: Two concurrent requests could both observe a valid OTP and both change the password. Consume-first makes the OTP single-use.

---

## P2-6 PostgreSQL pool size was implicit

### Finding

- Original audit ID: P2-6
- Original problem: `PrismaService` used node-pg defaults and only set `connectionTimeoutMillis`.
- Severity: P2
- Status: FIXED

### Implementation

Environment variables:

- `POSTGRES_POOL_MAX` default 10
- `POSTGRES_POOL_IDLE_TIMEOUT_MS` default 10000
- `POSTGRES_POOL_CONNECTION_TIMEOUT_MS` default 5000

Reasoning: the default Compose application deployment runs one API process, five always-on workers, and optionally physical. At 10 connections per process that is about 60 connections plus administration, under PostgreSQL 16 `max_connections=100`. Prefetch and recovery concurrency wait on the pool; they do not each need a dedicated connection. Dashboard aggregation timeout remains 15 seconds.

### Verification

Env validation defaults are covered by unit tests. Pool saturation under replica scale-out was not load-tested.

---

## P2-7 Missing list and recovery indexes

### Finding

- Original audit ID: P2-7
- Original problem: Paginated lists sort by timestamp plus id without matching indexes. Recovery queries also filter by status and age.
- Severity: P2
- Status: FIXED, without claiming unmeasured speedups.

### Implementation

Migration `20261231200000_pre_submission_indexes_and_name_checks`:

| Index | Purpose | Column order | Trade-off |
| --- | --- | --- | --- |
| `payments(created_at, id)` | Unfiltered payment list `ORDER BY created_at DESC, id DESC` | timestamp then id matches the sort | Extra write cost on payment insert/update of those columns |
| `products(created_at, id)` | Product list sort | same | Same write cost |
| `inventories(updated_at, id)` | Inventory list sort | same | Restock updates `updated_at` |
| `digital_entitlements(granted_at, id)` | Entitlement list sort | same | Insert-only for grants |
| `subscriptions(created_at, id)` | Subscription list sort | same | Insert/update cost |
| `shipments(created_at, id)` | Unfiltered shipment list | existing `(status, created_at)` does not help unfiltered sort | Extra index |
| `payments(status, created_at)` | Stale PENDING payment recovery | equality on status, range on created_at | Complements existing status indexes |
| `order_items(status, updated_at)` | Stale PENDING fulfillment recovery | equality on status, range on updated_at | Complements retry/lease indexes |
| `outbox_events(aggregate_id, event_type, status)` | Skip unpublished recovery events and count prior events | aggregate then type then status | Extra write cost on outbox insert/status change |

Existing indexes such as `orders(created_at)`, `payments(status, paid_at)`, and `order_items(status, next_retry_at)` were left in place because they still match other queries.

### Verification: EXPLAIN ANALYZE on the development database

These measurements are from current development data after the migration. They are not a before/after benchmark.

- `payments ORDER BY created_at DESC, id DESC LIMIT 20`: Index Only Scan Backward using `payments_created_at_id_idx`, execution time 0.057 ms.
- `products ORDER BY created_at DESC, id DESC LIMIT 20`: Index Only Scan Backward using `products_created_at_id_idx`, execution time 0.042 ms.
- stale PENDING payments: Index Scan using `payments_status_created_at_idx`, execution time 0.020 ms, 0 rows.
- unpublished outbox lookup: Index Scan using `outbox_events_aggregate_id_event_type_status_idx`, execution time 0.018 ms, 0 rows.
- stale PENDING fulfillment join: planner used `order_items_status_processing_expires_at_idx` on `status = PENDING` and filtered `updated_at`. The new `(status, updated_at)` index was not chosen on this small current dataset. No performance improvement is claimed for that query.

---

## P2-8 Application clocks used for lease and recovery decisions

### Finding

- Original audit ID: P2-8
- Original problem: Payment recovery compared `processingExpiresAt` and `nextRetryAt` with `Date.now()`. Fulfillment `loadContext` did the same for lease validity. Recovery retry scheduling used `new Date()`.
- Severity: P2
- Status: FIXED for the audited claim and recovery paths.

### Implementation

- Payment lock query now returns `lease_valid` and `retry_due` from PostgreSQL `NOW()`.
- `claimRecoverable` uses those flags.
- Fulfillment `loadContext` reads lease validity with `processing_expires_at > NOW()`.
- Expired-lease retry scheduling sets `next_retry_at = NOW()`.
- Guarded updates already used `processing_expires_at > NOW()`.

Outbox claiming already used database time. Logging durations still use `Date.now()` because they are not correctness-sensitive.

### Verification

E2E recovery tests expire leases with `NOW() - INTERVAL '1 second'` rather than the worker clock. A dedicated cross-host clock-skew test was not practical in this environment.

---

## P2-9 Expired digital item with leftover entitlement stayed PROCESSING

### Finding

- Original audit ID: P2-9
- Original problem: Recovery logged `INCONSISTENT_ENTITLEMENT` and returned `inconsistent`, leaving the item `PROCESSING` forever.
- Severity: P2
- Status: FIXED

### Implementation

If an entitlement exists and customer, product, and order item match, recovery completes the item and finalizes the order. If identity does not match, recovery fails the item with `INCONSISTENT_ENTITLEMENT`. No second entitlement is inserted.

### Verification

- Matching entitlement: item became `COMPLETED`, entitlement count remained 1.
- Mismatched product: item became `FAILED` with `INCONSISTENT_ENTITLEMENT`, entitlement count remained 1.

---

## P2-10 Test isolation (historical configuration)

### Finding

- Original audit ID: P2-10
- Original problem: Dashboard unit tests opened the development PostgreSQL database. E2E isolated PostgreSQL and RabbitMQ, but Redis used the development DB index.
- Severity: P2
- Status: FIXED

### Implementation

- Dashboard PostgreSQL aggregation tests moved to `backend/test/dashboard-postgres.e2e-spec.ts`, which uses the E2E database.
- Unit dashboard tests are mock-only.
- At the time of this hardening run, E2E set `REDIS_DB=1`. Development remained `REDIS_DB=0`.
- Tests still delete specific rate-limit keys. No `FLUSHALL` exists in the repository.

### Verification

- Unit tests passed without the previous development-database dashboard block.
- At that time, E2E global setup migrated `orderflow_e2e`.
- After E2E, development `orders` count was 208 and `orderflow_e2e` `orders` count was 204. Redis DB 0 had 21 keys and Redis DB 1 had 15 keys. Those post-run counts show the two databases and Redis indexes were distinct in that historical run. A before/after snapshot of development orders was not taken, so “development orders were unchanged” is supported by isolation configuration and distinct databases, not by a counted before/after comparison. Current E2E configuration is shared `orderflow` / Redis DB `0` (see the historical banner above).

---

## P2-11 README infrastructure versions

### Finding

- Original audit ID: P2-11
- Original problem: README badges said PostgreSQL 18 and Redis 8. Compose runs `postgres:16-alpine` and `redis:7.4-alpine`.
- Severity: P2
- Status: FIXED

Images were not upgraded. Badges now say PostgreSQL 16 and Redis 7.4. RabbitMQ remains 4.

---

## P2-12 First-run migrations and health semantics

### Finding

- Original audit ID: P2-12
- Original problem: Getting started omitted migrations. Docker backend health uses `/health/live`.
- Severity: P2
- Status: FIXED in documentation. Liveness-only container health was preserved.

Getting started now runs `prisma:deploy` before seed and backend start. README states that `/health/live` is process liveness and `/health/ready` checks PostgreSQL, Redis, and RabbitMQ.

Verified locally after restart: `/api/v1/health`, `/health/live`, and `/health/ready` all returned HTTP 200 with PostgreSQL, Redis, and RabbitMQ up.

---

## P3-1 JWT_EXPIRES_IN had no maximum

- Status: FIXED
- `JWT_EXPIRES_IN` is rejected above `7d`.
- Unit test rejects `8d`.

## P3-2 Dashboard token in localStorage

- Status: DEFERRED / ACCEPTED by scope
- Reason: the assignment requires the existing Bearer + localStorage approach. Cookies and refresh tokens were forbidden.

## P3-3 Pagination page had no maximum

- Status: FIXED
- `MAX_PAGE = 1000` is enforced on `PaginationQueryDto`.

## P3-4 Order detail returns full event history

- Status: DEFERRED
- Reason: changing the order-detail payload would change the existing API contract.

## P3-5 Customer name CHECK constraints

- Status: FIXED
- Migration adds non-blank checks for `first_name` and `last_name`. Development data had 0 blank names before apply.

## P3-6 Work queues have no dead-letter exchange

- Status: DEFERRED
- Reason: adding DLX arguments to existing quorum queues can fail with `PRECONDITION_FAILED`. The assignment forbids new queues and infrastructure changes of that kind.

## P3-7 No DLQ or FAILED outbox replay path

- Status: DEFERRED
- Reason: the assignment forbids purging or replaying existing DLQ messages, and a replay tool is outside this hardening scope.

## P3-8 Confirm-channel drain wait race

- Status: FIXED
- The producer now attaches a drain listener before `publish()`. If `publish()` returns false and drain already fired, it does not wait for a second drain event.

## P3-9 Worker containers have no health probe

- Status: DEFERRED
- Reason: worker-only processes have no HTTP server. Adding worker health would be a process-architecture change. Metrics and tracing were deferred to the Monitoring and Observability phase; later phases implemented per-process `/metrics` listeners (not HTTP health probes on workers) and tracing.

## P3-10 No scrapeable metrics endpoint

- Status: DEFERRED (superseded by later phases)
- Reason: explicitly deferred to the Monitoring and Observability phase; later phases added dedicated per-process `/metrics` listeners. Docker mode uses `METRICS_PORT=9100`; local mode uses ephemeral ports registered through Prometheus file-SD targets.

---

## Remaining limitations (at the time of this hardening run)

> These limitations describe the 31 December hardening state. Later verification is recorded in [`final-reliability-verification.md`](final-reliability-verification.md), and later observability phases replaced the deferred metrics/tracing items; current E2E configuration is shared `orderflow` / Redis DB `0`.

- Simulated OTP codes remain in logs.
- Redis token-version loss can make old `tv=0` tokens valid again.
- Auth fails closed when Redis is down; order creation still fails open.
- OTP consume-before-password-update can require a new OTP after a later write failure.
- Dashboard stampede protection was unit-tested with mocks, not a live multi-process stampede.
- Compiled and Docker OTP retrieval was not re-executed in this verification run; the production `NODE_ENV` skip was removed in code.
- Index benefit for stale PENDING fulfillment was not observed on the current small dataset.
- Physical recovery remains disabled unless explicitly enabled.
- Historical development orders, DLQ messages, and refunds were not modified.

## Verification log

| Check | Result |
| --- | --- |
| Prisma validate | Schema valid |
| Prisma generate | Client generated |
| Migration status | Development and E2E databases up to date after `20261231200000_pre_submission_indexes_and_name_checks` |
| Backend typecheck | Passed |
| Backend lint | Passed |
| Unit tests | 254 passed |
| E2E tests | 162 passed |
| Backend production build | Passed |
| Frontend typecheck | Passed |
| Frontend production build | Passed |
| Docker Compose config | Passed for infra and app files |
| Health / live / ready | HTTP 200 after restart |

During backend production build, watch-mode processes exited because `dist/main` was missing. The API `--all` process and the physical worker were restarted and were running at the end of verification. The frontend watch process remained running.
