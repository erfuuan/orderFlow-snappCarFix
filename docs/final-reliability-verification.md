# OrderFlow final reliability verification

## Phase 7 — clean source installation and delivery verification (1 January 2027)

**Overall verdict: PASS for clean source installation and runtime smoke testing, with documented external limitations.** Existing local Docker infrastructure and shared data were preserved.

### Verification results

- **PASS** — Clean source installation from the provided backend and frontend lockfiles succeeded.
- **PASS** — Runtime smoke testing succeeded.

### Limitations

- **BLOCKED (external)** — Docker image builds were blocked by external Docker Hub connectivity.
- **NOT VERIFIED** — Fresh empty-database migration execution was not verified.
- **ACCEPTED LIMITATION** — Clean-copy metrics discovery had a bind-mount limitation.

---

## Phase 5 — frontend final review (1 January 2027)

**Overall verdict: PASS, with documented limitations.** This section records the frontend browser review against the production frontend build on port 3001 with the live backend on port 3000 and the healthy local PostgreSQL, Redis, and RabbitMQ containers. Existing uncommitted work was preserved. No backend code, dependency, or API endpoint was added. No shared database was reset, no queue was purged, no Redis database was flushed, and no volume was deleted.

### Issues found and fixed

| Finding | Minimal change | Verification |
| --- | --- | --- |
| React production error `#418` (`Hydration failed because the server rendered HTML didn't match the client`) appeared on authenticated hard navigations and repeat visits. | `frontend-app/src/providers/auth-provider.tsx` now waits for the existing app-hydration store before resolving the stored session: `useSyncExternalStore(subscribeAppHydrated, getAppHydrated, getServerAppHydrated)` gates the session effect, matching the server loading shell before the auth shell swaps in. | Production rebuild completed. Repeated authenticated hard navigations across 10 routes and the full interaction run produced no `#418`, no `pageerror`, and no hydration console error. |
| Auth pages requested `/images/auth-workshop.webp`, which does not exist in `frontend-app/public/` or in Git history, causing a 404 console error. | Removed the unused background layer and `WORKSHOP_SRC` reference from `frontend-app/src/features/auth/auth-layout.tsx`; the existing green gradient layers remain. | `/login`, `/signup`, and `/forgot-password` each loaded 200 with a valid wordmark image, no `auth-workshop` DOM reference, no 404, and no console error. |

Because frontend source changed, `npm run typecheck`, `npm run lint`, and `npm run build` were rerun for `frontend-app`; all passed (23 generated routes). Previously completed lockfile, `npm ci`, audit, full multi-page/mobile, and RLS checks were not repeated unnecessarily.

### Lockfile check

- `frontend-app/package-lock.json` exists.
- `git check-ignore -v frontend-app/package-lock.json backend/package-lock.json` exited 1 with no output, so neither lockfile is ignored by Git and both are tracked-eligible.

### Browser interaction results

All checks below used Playwright Chromium against the production frontend and live backend.

| Area | Observed behavior | Verdict |
| --- | --- | --- |
| Signup | Empty submit showed required-field validation; valid signup returned 201, stored the access token, and reached the dashboard for the synthetic test customer. | **PASS** |
| Logout and auth guard | Log out cleared the token and navigated to `/login`; visiting `/orders` while signed out redirected to `/login`. | **PASS** |
| Login | Wrong password returned 401 and showed the invalid-credentials alert; correct password returned 200 and reached the dashboard. | **PASS** |
| Password reset | Forgot-password returned 200; the simulated OTP was read programmatically from the backend log; wrong OTP returned 401 with the invalid/expired-code alert; correct OTP returned 200 and redirected to `/login`. Old password then returned 401 and the new password returned 200. | **PASS** |
| Orders list | Ten rows per page; Next/Previous pagination, exact-order-ID search, status `FAILED` filter, from-date filter, and Refresh all returned 200 and updated the table. | **PASS** |
| Create order dialog | Visible UUID `Idempotency-Key`; add/remove item; empty-submit validation; customer selection; digital product `Phase 5 Demo Digital` fixed quantity; estimate `1,000 Toman`; `POST /api/v1/orders` returned 201 with the idempotency header and navigated to order detail. The created test order `4d3756db-99c4-4bb8-bd92-c3d7920959cc` reached `COMPLETED` with one completed item. | **PASS** |
| Order detail | Auto-refresh reached terminal status; manual Refresh status returned 200; summary, payment information, three timeline events, and event metadata JSON rendered. Retry order and Retry item were enabled on a paid failed order, both confirmation dialogs opened and dismissed via Cancel with no mutation request, and Cancel order was disabled for the failed order. | **PASS** |
| Order cancel dialog UI | No eligible live `PENDING` order existed, so a client-side Playwright route interception supplied a mocked `PENDING` order response only. Cancel order was enabled, the confirmation dialog opened, and Keep order dismissed it without mutation. | **PASS (UI only)** |
| `/orders/new` route | Direct navigation opened the Create order dialog; Close navigated back to `/orders`. | **PASS** |
| Inventory detail | Inventory list navigated to `/inventories/[id]`; Refresh returned 200; restocking quantity `0` showed the validation toast without an API mutation; Back to inventory returned to `/inventories`. | **PASS** |
| Events page limitation | `GET /api/v1/order-events` returned 404 because `backend/src/modules/order-events/order-events.controller.ts` is an empty controller with no GET route. The frontend showed the friendly error state (`Could not load data` and the missing-endpoint message) and Try again retried the same 404. No backend endpoint was added. | **ACCEPTED LIMITATION** |

The only detail routes present are `/orders/[id]` and `/inventories/[id]`; both were exercised. Shipments has a list route only.

### Browser error summary

Across the final interaction run and targeted authenticated-navigation regression, there were **zero** page errors and **zero** hydration or missing-image console errors. Deliberate negative authentication tests produced their expected `401` responses. The only other console errors and HTTP responses at or above 400 were the expected three `404` responses from `/api/v1/order-events` on the Events page (initial load, automatic React Query retry, and manual Try again).

### Limitations and cleanup

- Live order cancellation confirmation was not executed because the shared database had no `PENDING` order with an unstarted payment; only the cancel-dialog opening and dismissal were checked with a mocked client response. No forced order state was created and no shared data was reset.
- The Events page remains an accepted limitation pending a future backend read endpoint.
- Frontend TypeScript, lint, and production build passed after the two frontend fixes.
- Temporary frontend production server (port 3001), backend `--all` process (port 3000), and physical worker were stopped after verification; no application listeners remained on ports 3000, 3001, or 3011. Docker infrastructure containers were left healthy.

---

## Phase 4 — live failure and resilience run (1 January 2027)

**Overall verdict: PASS, with an operational finding.** This section is the current Phase 4 run. The older verification below and the Phase 1 E2E results are separate evidence. The tests used the existing `orderflow` PostgreSQL database, Redis DB 0, and RabbitMQ vhost `/`. The shared PostgreSQL, Redis, and RabbitMQ containers were stopped one at a time after explicit approval and restored. No queue was purged, no Redis database was flushed, and no table or volume was deleted.

### Preflight and coverage review

Before testing, PostgreSQL, Redis, RabbitMQ, Prometheus, and Grafana were healthy. All main application queues had zero ready and unacknowledged messages and zero consumers; scoped outbox work and unresolved orders were zero. No backend, worker, or k6 workload was active. Existing dead-letter messages were preserved. The Phase 1 E2E suite had already passed 182 tests. In particular, `payments-rabbitmq.e2e-spec.ts`, `fulfillment-rabbitmq.e2e-spec.ts`, `payments-postgres.e2e-spec.ts`, `fulfillment-postgres.e2e-spec.ts`, `outbox-postgres.e2e-spec.ts`, `outbox-publisher.e2e-spec.ts`, and `physical-recovery.e2e-spec.ts` cover redelivery, duplicate claims, lease ownership, expired leases, retry, and DLQ behavior. Those automated tests were reviewed, not rerun as a substitute for the live checks below.

### Live scenario results

All timings are local observations, not service-level guarantees. Health means `/api/v1/health/live` and readiness means `/api/v1/health/ready`.

| Scenario | Failure behavior and recovery evidence | Verdict |
| --- | --- | --- |
| 1. Redis temporary outage | The stop/check/restart cycle took approximately 3.6 s. Health stayed 200; readiness changed to 503 with Redis `down`; authenticated `/auth/me` returned 503. After restart, readiness recovered in 1.5 s and `/auth/me` returned 200. | **PASS** |
| 2. RabbitMQ temporary outage | The stop/check/restart cycle took approximately 8.9 s. Health stayed 200; readiness was 503 with RabbitMQ `down`. Authenticated access stayed 200, and a test order was accepted with HTTP 201 into the transactional outbox while the broker was unavailable. Readiness recovered 6.6 s after restart. The order and its outbox event reached terminal/published states. | **PASS** |
| 3. PostgreSQL temporary outage | The stop/check/restart cycle took approximately 5.9 s. Health stayed 200; readiness was 503 with PostgreSQL `down`; `/auth/me` returned 500. Readiness recovered in 1.5 s after restart, `/auth/me` returned 200, and the test records remained intact. | **PASS** |
| 4. Worker termination during processing | A separate payment worker was killed while 6 payments were `PROCESSING` and 120 were `PENDING`. After restart, the recovery worker claimed the 6 expired leases (logged batch size 6 at 18:19:40 local); all 160 test payments became terminal: 128 succeeded, 32 expected simulator failures. | **PASS** |
| 5. Outbox publisher termination | A separate publisher was killed after publishing 100 of 160 payment events, leaving 60 `PENDING`. Restart published the remainder in 1.63 s. Final scoped outbox count: 410 `PUBLISHED`, zero unpublished. | **PASS** |
| 6. Duplicate message delivery | Three valid copies of one previously published payment envelope were routed through the existing exchange. The consumer logged duplicate detection; the target order still had one payment and one digital entitlement. | **PASS** |
| 7. Graceful shutdown during jobs | A digital worker received SIGTERM with 5 items `PROCESSING` and 88 `PENDING`. It logged consumer shutdown and exited in 80 ms; its in-flight work finished or returned for redelivery. After restart, all 160 items were terminal (128 completed, 32 cancelled) within 1.17 s. | **PASS** |
| 8. Expired processing lease recovery | The 6 payments left `PROCESSING` by the killed worker remained owned until lease expiry; the recovery worker logged a claim of exactly 6 after about one lease interval (60 s). All 6 subsequently became terminal, with no duplicate payment rows. Existing E2E tests separately cover stale-token rejection and outbox/fulfillment leases. | **PASS** |

Two orders were created for the infrastructure outages: one completed and one failed from the payment simulator; neither remained open. The 160 worker-test orders settled as 128 completed and 32 expected payment failures. Read-only SQL scoped to those two test customers found zero unresolved orders, zero duplicate payments per order, zero duplicate digital entitlements per item, and zero unpublished outbox events (3 and 410 published respectively). A read-only global inventory check found zero negative rows. Main RabbitMQ queues and retry queues were empty after testing; all test application processes were stopped. PostgreSQL, Redis, RabbitMQ, and monitoring were healthy at final check. No tracked configuration or application code was changed.

The worker run produced **122 extra digital fulfillment request outbox events** for already-requested items while the digital consumer was deliberately held back. The consumer treated them idempotently: 128 successful payments yielded exactly 128 entitlements and completed items. This is the same pending-recovery traffic amplification observed in Phase 3 under backlog. A minimal follow-up is to make pending recovery account for already published requests before emitting another event, then rerun its E2E coverage and load measurement. No code change was made in Phase 4.

An initial manual duplicate-delivery probe sent a payload without the required outbox envelope. The consumer rejected it with `UNSUPPORTED_EVENT_TYPE` and dead-lettered all three copies, as designed. A corrected probe using the persisted event ID and valid envelope passed. The three probe messages remain in the payment DLQ under the no-purge constraint: its ready count rose from 25 to 28. They are test artifacts, not lost order work. Other pre-existing DLQ messages were untouched.

### Phase 3 simultaneous restart investigation

Retained Docker logs show coordinated, graceful shutdowns of the shared services during the two interrupted normal-load attempts: Redis received SIGTERM and saved its AOF/RDB state; PostgreSQL logged a fast shutdown request and administrator-terminated connections; RabbitMQ stopped listeners and closed connections for shutdown. The first shutdown began around 14:09:06 UTC and all three started again around 14:09:07 UTC. The second shutdown began around 14:13:38 UTC and they restarted around 14:13:53 UTC. Docker inspection showed no OOM kill or per-container restart count. Historical Docker events for that window were unavailable. The evidence supports an external coordinated stop/restart, but does **not** identify who or what initiated it. The Phase 3 HTTP 500/503 responses during those windows are consistent with that infrastructure interruption.

### Measurement limits and remaining work

Outage and worker timings came from the local controller, SQL state, and application logs; process metrics for the short-lived split workers were not retained after shutdown. The failure injection used digital-only worker records, so it did not retest physical inventory lease effects live; existing E2E tests cover those paths. The 500 response from `/auth/me` during PostgreSQL loss is a generic dependency error; mapping known database-unavailable errors to 503 would make client retry behavior clearer, subject to separate approval. The source of the Phase 3 coordinated restarts remains unknown. No Phase 5 work was started.

---

> **Historical baseline verification (31 December 2026).** The current latest results are the Phase 7 clean source verification, Phase 5 frontend review and Phase 4 live failure/resilience sections above. The original baseline report below predates the Monitoring and Observability phase: metrics and tracing had not yet been added, and the original `--all` mode did not start physical consumption. It also used isolated test databases, Redis DBs and RabbitMQ vhosts (for example `orderflow_e2e`, Redis DB 1 or 3 and isolated vhosts). Those were historical test environments, not current configuration: current E2E defaults use shared PostgreSQL `orderflow`, Redis DB `0` and vhost `/`, and current `--all` starts the payment, digital, subscription, physical, outbox and recovery workers (physical recovery gated by `PHYSICAL_RECOVERY_ENABLED`). The measurements, regression results and limitations below are preserved as historical evidence; current setup is in [`../README.md`](../README.md) and [`architecture.md`](architecture.md).

This baseline report records the focused reliability verification performed on 31 December 2026, before the Monitoring and Observability phase. A follow-up on the same day fixed the backend Docker `npm ci` lockfile failure and re-verified clean image builds, isolated Compose startup, and regression tests. Every status below comes from source inspection plus an actual test, Docker run, or isolated process measurement. No password, access token, or reusable OTP value is included.

Status labels used in this report:

- **VERIFIED**: the concern was exercised against a real process and the observed behavior matched the intended design.
- **FIXED**: a bug was reproduced, a minimal code change was applied, and the regression tests passed.
- **ACCEPTED LIMITATION**: the remaining behavior is real, documented, and left unchanged because of the assignment constraints.
- **NOT REPRODUCED**: the suspected failure did not appear under the stated test.
- **NOT TESTED**: the item was outside this run.

Scope preserved throughout:

- Simulated OTP codes remain visible in logs.
- JWT token versions remain in Redis. No PostgreSQL token-version column was added.
- Authorization, RBAC, cookies, and refresh tokens were not implemented.
- The shared authenticated dashboard was preserved.
- Metrics and tracing had not been added at the time of this baseline verification; later phases added both (see the historical Phase 1–4 reports listed in [`../README.md`](../README.md)).
- Historical development orders were not modified.
- Existing DLQ messages were not purged or replayed.

---

## 1. Real Docker OTP verification

### Original concern

The pre-submission hardening report removed the `NODE_ENV=production` skip for simulated OTP delivery, but compiled and Docker OTP retrieval had not been re-executed against a live Dockerized backend.

### Actual implementation inspected

- `backend/src/modules/auth/auth.service.ts`: `forgotPassword`, `resetPassword`, `sendPasswordResetOtp`
- `backend/src/modules/auth/auth.controller.ts`: forgot/reset rate limits fail closed
- `backend/Dockerfile`: runtime `NODE_ENV=production`
- `deploy/apps/docker-compose.yml`: backend command `--backend`

OTP TTL is 120 seconds. The consume script allows 5 failed attempts, then deletes the OTP keys.

### Whether the concern was reproduced

The original uncertainty was real: Docker OTP had not been live-verified. The live Docker run then **VERIFIED** the complete password-reset flow. No OTP-delivery bug was found.

### Exact reproduction steps

1. Built a verification image from the backend source available during the OTP run. The project `Dockerfile` `npm ci` step failed under the image npm 10 because the lockfile was missing optional peer `chokidar@6.0.1`. That OTP run used the same Dockerfile stages with `npm install` instead of `npm ci`. Section 8 later restored `npm ci` and rebuilt the original Dockerfile.
2. Created isolated database `orderflow_verify` and applied all 14 migrations.
3. Started container `orderflow-otp-verify` on host port 3010 with `NODE_ENV=production`, `POSTGRES_DB=orderflow_verify`, `REDIS_DB=2`, and RabbitMQ vhost `orderflow-e2e`. Development port 3000 was left for the later restart of the local API.
4. Created a dedicated test customer through `POST /api/v1/auth/signup`.
5. Exercised forgot-password, Docker log OTP retrieval, attempt lockout, reset, reuse, old/new login, previous JWT rejection, and a 121-second expiration wait.

### Actual test results

| Step | Observed HTTP / behavior |
| --- | --- |
| Health live | 200 |
| Signup | 201, access token issued |
| Forgot-password | 200, body `{ "message": "If this phone is registered, a reset code was sent" }` |
| Simulated OTP in Docker logs | Present; one match after the first forgot-password, two matches after the second |
| Logs contained the test passwords | No |
| Invalid OTP | 401, `Invalid or expired OTP` |
| Five invalid attempts | Each 401 |
| Valid OTP after attempt limit | 401, `Invalid or expired OTP` |
| Second forgot-password | 200, same generic body |
| Reset with the fresh OTP | 200, `{ "message": "Password updated" }` |
| Reuse of the same OTP | 401, `Invalid or expired OTP` |
| Login with the old password | 401, `Invalid phone or password` |
| Login with the new password | 200 |
| Previously issued JWT on `GET /api/v1/auth/me` | 401, `Authentication required` |
| New JWT on `GET /api/v1/auth/me` | 200 |
| OTP submitted 121 seconds after issuance | 401, `Invalid or expired OTP` |
| Login with the already-reset password after the expiry check | 200 |

### Root cause, if confirmed

No OTP-delivery defect was confirmed. Docker production mode logged the simulated OTP and the reset flow completed.

### Files and functions modified

None for this area.

### Previous and new implementation

Unchanged. `sendPasswordResetOtp` still logs `Simulated SMS OTP phone=... otp=...` in every environment.

### Relevant actual code

```236:240:backend/src/modules/auth/auth.service.ts
  private sendPasswordResetOtp(phone: string, otp: string): void {
    // Demonstration delivery: the simulated code is logged for local, compiled and Docker runs.
    simulatedPasswordResetOtps.set(phone, otp);
    this.logger.log(`Simulated SMS OTP phone=${phone} otp=${otp}`);
  }
```

### Algorithm, synchronization mechanism, or design pattern used

OTP values are stored as HMAC-SHA256 digests in Redis with a 120-second TTL. Consumption is a Lua compare-and-delete script, so a successful reset is single-use.

### Why the chosen solution is correct

The assignment requires simulated OTP retrieval from logs, including Docker. The live container ran with `NODE_ENV=production` and still logged the code.

### Alternative solutions and trade-offs

A real SMS provider would remove log retrieval, but that is outside the assignment. Disabling simulation in production would make Docker review impossible.

### Remaining limitations

- **ACCEPTED LIMITATION**: OTP codes remain visible in application logs.
- The original OTP Docker run used a one-off image because `npm ci` failed on the incomplete lockfile. Section 8 records the later lockfile correction and the clean original-Dockerfile rebuild.

### Interview questions

1. **Why keep OTP hashes in Redis instead of PostgreSQL?**  
   OTP state is short-lived, needs TTL, and must be consumed atomically. Redis `EX` plus a Lua compare-and-delete script gives single-use consumption without a cleanup job. PostgreSQL remains the source of truth for the password hash.

2. **Why return the same forgot-password body for unknown phones?**  
   The endpoint is public. A distinct “phone not found” response would let an attacker enumerate registered customers. The Docker run confirmed both the known-phone success path and the generic response body.

**Status: VERIFIED**

---

## 2. Real multi-instance cache stampede test

### Original concern

Dashboard stampede protection had been unit-tested with mocks. A live two-process stampede, lock leak, Redis outage, slow aggregation, late lock acquisition, lock expiration, and failed aggregation had not been measured.

### Actual implementation inspected

`backend/src/modules/dashboard/dashboard.service.ts`:

- cache key prefix `orderflow:dashboard:overview:v1:`
- lock TTL 20s
- aggregation timeout 15s
- lock wait budget 18s, then a 2s late wait
- Redis read timeout 400ms
- late lock acquisition is released in `tryAcquireLock`
- Redis unavailability inside `DashboardService` falls back to PostgreSQL

Authenticated HTTP requests still pass through `JwtAuthGuard`, which reads the Redis token version.

### Whether the concern was reproduced

Normal concurrent misses did **not** stampede. One aggregation served 100 requests. No lock leak was observed. No dashboard code change was required.

### Exact reproduction steps

1. Started isolated Redis `orderflow-verify-redis` on port 6380 with AOF, `noeviction`, and a dedicated volume.
2. Compiled the backend and started two `--backend` processes on ports 3101 and 3102 against `orderflow_verify` and the isolated Redis.
3. Signed up a test customer, warmed `GET /api/v1/dashboard/overview?period=7d`, then deleted only that dashboard cache key.
4. Sent 100 concurrent authenticated requests, alternating ports.
5. Repeated smaller 10-request cases for Redis unavailability, slow aggregation (`LOCK TABLE orders ... pg_sleep(3)`), late lock acquisition (`DEBUG SLEEP 0.6`), lock expiration (`pg_sleep(21)`), and failed aggregation (`statement_timeout=1ms` on `orderflow_verify` only).

Development Redis data was not flushed or restarted.

### Actual test results

#### 100 concurrent cache misses across two instances

| Measurement | Actual value |
| --- | --- |
| Successful HTTP 200 | 100 |
| Failed HTTP | 0 |
| Wall time | 146 ms |
| Latency min / avg / p50 / p95 / p99 / max | 70 / 111 / 112 / 126 / 130 / 136 ms |
| Cache hits / misses in process logs | 96 / 4 |
| PostgreSQL aggregations | 1 |
| Aggregation duration | 55 ms |
| Unique `generatedAt` values | 1 |
| Remaining dashboard lock keys | none |

The four misses are the first readers on each instance plus waiters that observed the empty cache before the winner wrote it. All 100 responses shared one `generatedAt`.

#### Additional cases

| Case | Actual result |
| --- | --- |
| Redis unavailable | 10/10 dashboard HTTP 503 in 12 ms max. Body: `Authentication is temporarily unavailable`. JWT validation failed closed before `DashboardService` could fall back to PostgreSQL. |
| Slow aggregation, 2.8 s, within lock TTL | 10/10 HTTP 200, 1 aggregation of 2806 ms, max latency 2877 ms, no leftover lock |
| Late lock acquisition, Redis sleep 0.6 s > 400 ms acquire timeout | 10/10 HTTP 200, 1 aggregation of 21 ms, max latency 86 ms, no leftover lock |
| Lock expiration, table lock held 21 s | 9 HTTP 200, 1 HTTP 500, 9 aggregations of 711–793 ms, 1 query failure, max latency 20867 ms, no leftover lock |
| Failed aggregation, `statement_timeout=1ms` | 5/5 HTTP 500, query failed in 4–6 ms, no leftover lock. After timeout reset, dashboard returned 200. |

Requests did not wait indefinitely. The longest observed wait was 20867 ms, bounded by the aggregation timeout and lock lifetime.

### Root cause, if confirmed

No normal-path stampede or lock leak was confirmed. The lock-expiration case did produce multiple aggregations after the 20-second lock expired. That is a remaining limitation of the current lock-and-wait design, not a leak.

### Files and functions modified

None for this area.

### Previous and new implementation

Unchanged.

### Relevant actual code

```108:127:backend/src/modules/dashboard/dashboard.service.ts
    let lock = await this.tryAcquireLock(cacheKey);
    try {
      if (lock) {
        const raced = await this.readCache(cacheKey);
        if (raced.value) return raced.value;
      } else {
        const waited = await this.waitForCache(cacheKey);
        if (waited) return waited;
        lock = await this.tryAcquireLock(cacheKey);
        if (lock) {
          const raced = await this.readCache(cacheKey);
          if (raced.value) return raced.value;
        } else {
          const latest = await this.readCache(cacheKey);
          if (latest.value) return latest.value;
          if (!latest.unavailable) {
            const late = await this.waitForCache(cacheKey, 2_000);
            if (late) return late;
          }
        }
      }
```

```345:366:backend/src/modules/dashboard/dashboard.service.ts
  private async tryAcquireLock(cacheKey: string): Promise<{ release: () => Promise<void> } | null> {
    try {
      const lock = this.redis.createLock(`dashboard:overview:${cacheKey.slice(CACHE_KEY_PREFIX.length)}`, LOCK_TTL_MS, {
        retryAttempts: 0,
      });
      const acquirePromise = lock.acquire();
      try {
        const handle = await withTimeout(acquirePromise, REDIS_TIMEOUT_MS);
        return {
          release: async () => {
            await withTimeout(lock.release(handle), REDIS_TIMEOUT_MS).catch(() => undefined);
          },
        };
      } catch {
        void acquirePromise
          .then((handle) => lock.release(handle))
          .catch(() => undefined);
        return null;
      }
```

### Algorithm, synchronization mechanism, or design pattern used

Single-flight cache fill with a Redis lock, bounded waiter polling, and late-acquire cleanup. PostgreSQL remains authoritative if Redis is unavailable inside the dashboard service.

### Why the chosen solution is correct

The live 100-request run produced one aggregation and no leftover lock. That is the required normal-path property.

### Alternative solutions and trade-offs

A process-local mutex would not coordinate two API instances. A longer lock TTL would hide slow queries but increase crash recovery time. Request coalescing inside one Node process would not help the second instance.

### Remaining limitations

- **ACCEPTED LIMITATION**: if aggregation outlives the 20-second lock, waiters can start additional aggregations. The live lock-expiration case produced 9 aggregations and one 15-second timeout.
- **ACCEPTED LIMITATION**: authenticated dashboard HTTP fails closed with 503 when Redis is down, because JWT validation requires Redis. The dashboard service’s PostgreSQL fallback is not reached on that path.
- After wait exhaustion, a request may still aggregate without the lock. The 100-request run did not need that fallback.

### Interview questions

1. **Why must lock TTL be greater than aggregation timeout?**  
   If the lock expires while the winner is still querying PostgreSQL, a waiter can acquire a new lock and start a second aggregation. The live expiration test showed that exact failure mode: 9 aggregations after a 21-second table lock.

2. **Why release a lock that arrives after the acquire timeout?**  
   `tryAcquireLock` waits 400 ms. If Redis later grants the lock, the caller has already moved on. The late `then(release)` prevents a 20-second orphan lock. The live late-lock case left no `lock:dashboard:overview:*` keys.

**Status: VERIFIED** for the normal stampede path. Lock expiration multi-aggregation is an **ACCEPTED LIMITATION**.

---

## 3. Redis JWT persistence verification

### Original concern

Token versions live in Redis. Persistence, eviction, TTL, Redis restart, Redis outage, and recovery had not been live-verified. Complete Redis data loss can restore version-zero behavior.

### Actual implementation inspected

- Key: `auth:tokenver:{customerId}`
- Missing key reads as version 0
- Reset increments the key and sets TTL to 8 days
- `JWT_EXPIRES_IN=24h`, schema maximum 7d
- Development Redis: `appendonly yes`, `maxmemory-policy noeviction`, volume `orderflow-redis-data` mounted at `/data`
- Isolated verification Redis used the same AOF and `noeviction` settings

### Whether the concern was reproduced

The intended persistence and fail-closed behavior was **VERIFIED** on an isolated Redis. Complete data-loss restoration of version 0 remains an **ACCEPTED LIMITATION**. Development Redis was inspected read-only and was not restarted.

### Exact reproduction steps

1. Inspected development Redis: `appendonly=yes`, `aof_enabled=1`, `maxmemory-policy=noeviction`, volume `orderflow-redis-data`.
2. Used isolated Redis on port 6380 and backend port 3101.
3. Signed up a customer. Token-version key was absent, TTL `-2`.
4. Reset the password. Previous JWT returned 401. Token version became `1` with TTL `691200` seconds.
5. Restarted the isolated Redis container, keeping the volume.
6. Stopped Redis, then started it again.

### Actual test results

| Step | Observed result |
| --- | --- |
| Version before reset | key missing, TTL -2, treated as 0 |
| Reset | HTTP 200 |
| Previous JWT after reset | 401 |
| Version after reset | `1`, TTL 691200 s (8 days) |
| Login with new password | 200 |
| After Redis restart with volume | version still `1`, TTL 691198 s; old JWT 401; current JWT 200; new-password login 200 |
| Redis stopped | `GET /auth/me` 503; login 503; forgot-password 503 |
| Redis started again | version still `1`; old JWT 401; current JWT 200; new-password login 200 |
| Reset while Redis was down | 503, `Authentication is temporarily unavailable`; previous password still worked; attempted new password 401 |

### Root cause, if confirmed

No persistence bug was confirmed. AOF plus the named volume preserved token version 1 across restart.

### Files and functions modified

None for this area.

### Previous and new implementation

Unchanged. Token versions remain in Redis.

### Relevant actual code

```189:197:backend/src/modules/auth/auth.service.ts
  async readTokenVersion(customerId: string): Promise<number> {
    try {
      const raw = await this.redis.client.get(authTokenVersionKey(customerId));
      const parsed = Number(raw ?? 0);
      return Number.isInteger(parsed) && parsed >= 0 ? parsed : 0;
    } catch (error) {
      this.logger.warn(`Token version check failed because Redis is unavailable: ${describeError(error)}`);
      throw new ServiceUnavailableException('Authentication is temporarily unavailable');
    }
  }
```

```242:256:backend/src/modules/auth/auth.service.ts
  private async invalidateSessions(customerId: string): Promise<void> {
    const key = authTokenVersionKey(customerId);
    let lastError: unknown;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        await this.redis.client.incr(key);
        // Keep the version at least as long as the longest allowed access token.
        await this.redis.client.expire(key, 8 * 24 * 60 * 60);
        return;
```

### Algorithm, synchronization mechanism, or design pattern used

Monotonic Redis counter compared with JWT claim `tv`. Authentication fails closed on Redis errors instead of treating failure as version 0.

### Why the chosen solution is correct

The live restart kept version 1, so the pre-reset JWT stayed rejected. The live outage returned 503 rather than accepting the token.

### Alternative solutions and trade-offs

A PostgreSQL `token_version` column would survive Redis loss, but the assignment forbids that move. An in-memory counter would not survive process restart and would not coordinate two API instances.

### Remaining limitations

- **ACCEPTED LIMITATION**: complete Redis data loss, or deletion of `auth:tokenver:*` without AOF/RDB recovery, makes missing keys read as version 0. A previously issued `tv=0` JWT can become valid again until it expires.
- Token-version keys expire after 8 days. That is longer than the 7-day JWT maximum, so a still-valid token cannot outlive its Redis version under normal TTL expiry.
- `noeviction` prevents Redis from silently dropping version keys under memory pressure; writes fail instead.

### Interview questions

1. **Why fail closed when Redis cannot read the token version?**  
   Treating a Redis error as version 0 would resurrect revoked `tv=0` tokens during an outage. The live outage returned 503 for `/auth/me` and login.

2. **Why is AOF plus a persistent volume not the same as durable revocation?**  
   AOF protects against process restart. It does not protect against volume deletion or `FLUSHALL`. After complete loss, missing keys again mean version 0.

**Status: VERIFIED**. Complete Redis data loss is an **ACCEPTED LIMITATION**.

---

## 4. Stale PENDING recovery and Manual Retry budget

### Original concern

`recoverStalePendingFulfillmentItem` counted every historical fulfillment outbox event for the item. After the lifetime limit was reached, Manual Retry created a new outbox event, but the next stale recovery immediately failed again because historical rows remained.

### Actual implementation inspected

- `FulfillmentService.listStalePendingFulfillmentItems`
- `FulfillmentService.recoverStalePendingFulfillmentItem`
- `OrderRetryService.retryItem` / `retryEligibleItems`
- `FULFILLMENT_PENDING_RECOVERY_MAX_OUTBOX_EVENTS` default 4
- Manual Retry writes `RETRY_SCHEDULED` with `metadata.trigger = MANUAL` and inserts a new outbox event without deleting history or resetting `attempts`

### Whether the concern was reproduced

**Yes.** Isolated E2E reproduced the bug before the fix:

1. Created a paid DIGITAL item and marked the original fulfillment outbox event `PUBLISHED`.
2. Did not run a fulfillment consumer.
3. Drove stale PENDING recovery until the item became `FAILED` with `pending fulfillment recovery exhausted`.
4. Called authenticated `POST /api/v1/orders/:id/items/:itemId/retry` and received 202. A new outbox event was created. `attempts` remained 0.
5. Marked the replacement event published and made the item stale again.
6. The next recovery returned `failed` immediately instead of `recovered`.

### Exact reproduction steps

The reproduction is encoded in `backend/test/pending-recovery-budget.e2e-spec.ts`. Before the fix, the assertion `resolves.toBe('recovered')` after Manual Retry received `failed`.

### Actual test results

Before the fix:

- First recovery cycle exhausted and the item became `FAILED`.
- Manual Retry returned 202 and created one new outbox event.
- The next stale recovery returned `failed` immediately.

After the fix, the same file passed, including:

- a usable second-cycle recovery budget
- a second exhaustion only after the new cycle reached its own limit
- duplicate recovery instances producing one `recovered` result
- delayed original and retry messages completing the item with one digital entitlement

### Root cause, if confirmed

The recovery budget was lifetime-scoped:

```sql
SELECT COUNT(*)::int AS count
FROM outbox_events
WHERE aggregate_id = $item
  AND event_type = $eventType
```

Manual Retry does not delete historical outbox events, so the count stayed at or above 4 forever after the first exhaustion.

### Files and functions modified

- `backend/src/modules/fulfillment/fulfillment.service.ts`: `recoverStalePendingFulfillmentItem`
- `backend/test/pending-recovery-budget.e2e-spec.ts`: new regression coverage

### Previous and new implementation

Previous: count all matching outbox events for the item lifetime.

New: count only events created at or after the latest Manual Retry event for that item. If the item has never been manually retried, the lower bound is `-infinity`, so the first cycle still counts the original payment event.

No schema change was required. The cycle boundary already exists in `order_events`.

### Relevant actual code

```820:835:backend/src/modules/fulfillment/fulfillment.service.ts
      const counted = await tx.$queryRaw<Array<{ count: number }>>`
        SELECT COUNT(*)::int AS count
        FROM outbox_events
        WHERE aggregate_id = ${orderItemId}::uuid
          AND event_type = ${eventType}
          AND created_at >= COALESCE(
            (
              SELECT MAX(created_at)
              FROM order_events
              WHERE order_item_id = ${orderItemId}::uuid
                AND event_type = 'RETRY_SCHEDULED'::order_event_type
                AND metadata->>'trigger' = 'MANUAL'
            ),
            '-infinity'::timestamptz
          )
      `;
```

Manual Retry still preserves attempts and inserts a new event:

```243:257:backend/src/modules/orders/order-retry.service.ts
      const updated = await tx.$executeRaw`
        UPDATE order_items
        SET
          status = 'PENDING'::order_item_status,
          max_attempts = ${item.newMaxAttempts},
          processing_token = NULL,
          processing_expires_at = NULL,
          next_retry_at = NULL,
          completed_at = NULL,
          failure_reason = NULL,
          updated_at = NOW()
        WHERE id = ${item.id}::uuid
          AND order_id = ${input.orderId}::uuid
          AND status = 'FAILED'::order_item_status
          AND attempts = ${item.attempts}
      `;
```

### Algorithm, synchronization mechanism, or design pattern used

Explicit recovery-cycle boundary using an existing persisted Manual Retry event. Automatic recovery remains bounded inside each cycle. Business `attempts` stay monotonic. Historical outbox rows stay in place.

### Why the chosen solution is correct

The Manual Retry event and the replacement outbox insert happen in the same transaction, so the replacement event’s `created_at` is included in the new cycle. Earlier cycle events are excluded. The post-fix E2E showed recovery working again after retry, then exhausting only after the new cycle reached its own limit.

### Alternative solutions and trade-offs

- Delete historical outbox events on retry: rejected; it destroys audit history.
- Reset a counter column: unnecessary schema change.
- Count from `ITEM_FAILED`: weaker, because a later Manual Retry is the actual cycle start.
- New table or queue: forbidden and unnecessary.

### Remaining limitations

- Automatic business retry does not open a new stale-PENDING budget. Only Manual Retry does, which matches the current state machine: pending-recovery exhaustion moves the item to `FAILED`, and only Manual Retry returns it to `PENDING`.
- Recovery remains bounded per cycle by `FULFILLMENT_PENDING_RECOVERY_MAX_OUTBOX_EVENTS`.

### Interview questions

1. **Why not reset `attempts` when Manual Retry starts a new recovery cycle?**  
   `attempts` is the business fulfillment attempt counter used by consumers and `expectedAttempts`. Recovery republish is not a business attempt. Resetting it would hide real processing history.

2. **Why is a new table unnecessary for the cycle boundary?**  
   Manual Retry already writes `RETRY_SCHEDULED` with `trigger=MANUAL` on `order_events`. That timestamp is a durable cycle marker and needs no extra queue or table.

**Status: FIXED**

---

## 5. Login and password-reset race condition

### Original concern

Reset consumed the OTP, incremented the Redis token version, then updated the PostgreSQL password hash. Login verified the password, then read the token version and signed a JWT. A concurrent login could therefore authenticate with the old password and receive a JWT that already carried the new token version.

### Actual implementation inspected

Original order:

1. Login: find customer → verify hash → read token version → sign JWT
2. Reset: consume OTP → find customer → hash new password → increment Redis version → update PostgreSQL hash

### Whether the concern was reproduced

**Yes.** Deterministic barriers on a listening HTTP server reproduced three failures before the fix:

- Login overlapping reset after session invalidation issued a JWT that `GET /auth/me` accepted with HTTP 200.
- Login that started before reset and finished after reset also left a valid JWT.
- Five concurrent old-password logins during reset also produced at least one surviving JWT.

### Exact reproduction steps

`backend/test/auth-concurrency.e2e-spec.ts` paused reset after `invalidateSessions` and paused login after password verification. After those barriers, the old-password JWT remained valid.

### Actual test results

Before the fix:

- Overlapping login JWT: `GET /auth/me` returned 200 instead of 401.
- Login started before reset: `GET /auth/me` returned 200 instead of 401.
- Concurrent logins during reset: at least one JWT remained valid.

After the fix, all five concurrency tests passed:

- Old-password login after the hash commit is 401.
- Login that started before reset and finished after reset cannot keep a valid old-password session.
- Concurrent old-password logins during reset do not leave a surviving session.
- Concurrent resets consume the OTP once: statuses 200 and 401.
- Password-hash update failure leaves the old password and previous JWT intact, and the consumed OTP cannot be reused.

### Root cause, if confirmed

Two stores were updated in an order that created a confused-deputy window:

```
Reset: consume OTP -> increment tv to 1 -> [window] -> update password hash
Login: verify old hash -> read tv=1 -> sign JWT(tv=1)
```

The JWT was valid because it carried the new version, even though it was issued from the old password.

Reversing only the two reset writes is not sufficient by itself. Login must also re-read the password hash after reading the token version. Otherwise a login that verified the old hash can still observe a later version.

### Files and functions modified

- `backend/src/modules/auth/auth.service.ts`: `login`, `resetPassword`, `toAuthResponse`, `invalidateSessions`
- `backend/src/modules/auth/auth-test.constants.ts`: deterministic barriers
- `backend/src/modules/auth/auth.service.spec.ts`
- `backend/test/auth-concurrency.e2e-spec.ts`

### Previous and new implementation

Previous reset order: invalidate Redis sessions, then update PostgreSQL.

New reset order: update PostgreSQL, then increment Redis, retrying the increment up to three times.

Previous login: verify hash, then sign with the current Redis version.

New login: verify hash, read Redis version, re-read the customer row, reject if the hash changed, then sign with the version read before the re-check.

### Before-and-after execution sequence

Before:

```
Reset                         Login
-----                         -----
consume OTP
increment tv 0 -> 1
                              verify old password
                              read tv=1
                              issue JWT tv=1
update password hash
GET /me with that JWT -> 200
```

After:

```
Reset                         Login
-----                         -----
consume OTP
update password hash
                              verify old password -> fail, or
                              if login verified earlier:
                                read tv
                                re-read hash
                                hash changed -> 401
increment tv 0 -> 1
```

If login verified the old password, read `tv=0`, re-read the still-old hash, and signed `tv=0` before reset incremented, the later increment invalidates that JWT.

### Relevant actual code

```100:118:backend/src/modules/auth/auth.service.ts
  async login(dto: LoginDto): Promise<AuthResponseDto> {
    const customer = await this.customers.findByPhone(dto.phone);
    const passwordHash = customer?.passwordHash ?? this.dummyPasswordHash;
    const matches = await this.verifyPassword(passwordHash, dto.password);

    if (!customer || !customer.passwordHash || !matches) {
      throw new UnauthorizedException(INVALID_CREDENTIALS);
    }

    await authTestHooks.afterPasswordVerified?.();
    const tokenVersion = await this.readTokenVersion(customer.id);
    const latest = await this.customers.findByPhone(dto.phone);
    if (!latest || latest.id !== customer.id || latest.passwordHash !== customer.passwordHash) {
      throw new UnauthorizedException(INVALID_CREDENTIALS);
    }

    this.logger.log(`Customer logged in customerId=${customer.id}`);
    return this.toAuthResponse(customer, tokenVersion);
  }
```

```175:183:backend/src/modules/auth/auth.service.ts
    const passwordHash = await hash(dto.password, { type: argon2id });
    // Consume-before-update stays: a failed password write may require a new OTP, but concurrent reuse is prevented.
    // The password hash is committed before the token-version increment so a concurrent login cannot
    // authenticate with the old password and then mint a JWT that already carries the new version.
    await authTestHooks.beforePasswordHashUpdate?.();
    await this.customers.updatePasswordHash(customer.id, passwordHash);
    await authTestHooks.afterPasswordHashUpdate?.();
    await this.invalidateSessions(customer.id);
```

### Algorithm, synchronization mechanism, or design pattern used

Optimistic revalidation across two stores:

- PostgreSQL password hash is the authentication secret.
- Redis token version is the session epoch.
- Login snapshots the hash, then re-reads it after sampling the epoch.
- Reset commits the new secret before advancing the epoch.

OTP consumption remains a Redis Lua single-use operation and still happens before either write.

### Why the chosen solution is correct

An old-password login can no longer observe the new token version while the old hash is still stored, because the hash is committed first. If the hash changes after login sampled the epoch, the re-read rejects the login. If login finishes entirely before the increment, the JWT carries the old epoch and dies when reset increments.

### Alternative solutions and trade-offs

- Reverse only the two reset writes: incomplete, because login could still sign after a later increment if it did not re-read the hash.
- Distributed transaction across Redis and PostgreSQL: unavailable and unnecessary.
- Move token versions to PostgreSQL: forbidden by the assignment.
- Increment first, then update the hash: this is the reproduced bug.

### Remaining limitations

- **ACCEPTED LIMITATION**: there is still no distributed transaction. If the password hash commits and all three Redis increments fail, reset returns 503. The new password is already stored, and previously issued JWTs can remain valid until Redis recovers and a later increment succeeds, or until those JWTs expire.
- If the password-hash update fails, the OTP is already consumed and a new forgot-password request is required. Concurrent OTP reuse remains impossible.
- Redis failure during reset, observed live, returned 503 before any password change.

### Interview questions

1. **Why is reversing the password update and token-version increment not enough?**  
   Login is two steps: verify the PostgreSQL hash, then read the Redis version. If login verified the old hash and then reset increments the version before login signs, login can still mint a JWT with the new version unless it re-reads the hash after sampling the version.

2. **What happens if PostgreSQL accepts the new hash and Redis increment fails?**  
   Reset returns 503, so the client is not told that sessions were revoked. The password is already new. Old JWTs remain valid until Redis recovers and the version is incremented, or until the JWTs expire. That is the remaining cross-system limitation of keeping revocation state in Redis.

**Status: FIXED**

---

## 6. Regression verification

| Check | Result |
| --- | --- |
| Unit tests | 39 files, 255 tests, all passed |
| Isolated E2E tests | 30 files, 170 tests, all passed |
| Backend typecheck | Passed |
| Backend lint | Passed |
| Backend production build | Passed |
| Frontend typecheck | Passed |
| Frontend production build | Passed |
| Prisma validate | Schema valid |
| Prisma migrate status | Development database `orderflow` up to date |
| Docker Compose config | Infra and app files validated |
| Health live / ready | HTTP 200 / 200 |
| Frontend | HTTP 200 on port 3001 |

The first E2E run in this session inherited leftover isolated-test environment variables and was discarded. The clean rerun used `orderflow_e2e`, Redis DB 1, and vhost `orderflow-e2e`, and passed 170/170.

After the later lockfile fix in section 8, unit tests again passed 255/255, isolated E2E again passed 170/170, and backend typecheck and lint passed. Clean original-Dockerfile image builds are recorded in section 8.

Development services after verification:

- PostgreSQL, Redis, RabbitMQ: healthy
- Backend `--all` on port 3000
- Physical worker
- Frontend on port 3001

Temporary stampede processes, the Docker OTP container, the isolated Redis instance, and the later isolated Compose verification stack were stopped.

---

## 7. Summary of statuses

| Area | Status |
| --- | --- |
| Docker OTP password-reset flow | VERIFIED |
| Simulated OTP remaining in logs | ACCEPTED LIMITATION |
| Multi-instance cache stampede, normal concurrent misses | VERIFIED |
| Dashboard lock leak | NOT REPRODUCED |
| Stampede after lock expiration | ACCEPTED LIMITATION |
| Authenticated dashboard during Redis outage | ACCEPTED LIMITATION |
| Redis JWT persistence across restart | VERIFIED |
| Auth fail-closed during Redis outage | VERIFIED |
| Token version restored to 0 after complete Redis data loss | ACCEPTED LIMITATION |
| Stale PENDING recovery budget after Manual Retry | FIXED |
| Login / password-reset race | FIXED |
| Backend Docker `npm ci` lockfile sync | FIXED |
| Metrics and tracing | NOT TESTED |

Confirmed issues:

1. Stale PENDING recovery counted lifetime outbox events, so Manual Retry had no usable recovery budget.
2. Login could issue a still-valid JWT from the old password after reset had already incremented the Redis token version.
3. The backend lockfile omitted nested optional peer `chokidar@6.0.1`, so Docker npm 10 `npm ci` failed.

Fixed issues: the three confirmed bugs above.

New regression tests:

- `backend/test/pending-recovery-budget.e2e-spec.ts`
- `backend/test/auth-concurrency.e2e-spec.ts`
- unit coverage for login hash revalidation and reset invalidation failure after the password write

---

## 8. Docker `npm ci` lockfile fix

### Original concern

The original backend `Dockerfile` failed at `RUN npm ci` during final reliability verification. Docker OTP verification then used a temporary image with `npm install`. That workaround is not acceptable for a reproducible build.

### Actual implementation inspected

- `backend/Dockerfile`: `FROM node:22-bookworm-slim`, then `RUN npm ci`
- `frontend-app/Dockerfile`: `RUN npm ci`
- `backend/package.json`: no `chokidar` dependency. Dev dependencies include `@nestjs/cli@^12.1.0` and `@nestjs/schematics@^12.1.0`
- `backend/package-lock.json`: lockfileVersion 3
- Host toolchain: Node `v22.18.0`, npm `11.20.0`
- Image toolchain from `node:22-bookworm-slim`: Node `v22.24.0`, npm `10.9.9`

Relevant locked tree:

- `@nestjs/cli@12.1.0` depends on `chokidar@5.0.0`
- `@nestjs/cli` also depends on `@angular-devkit/core@22.2.7`, whose optional peer is `chokidar@^5.0.0`
- `@nestjs/schematics@12.1.0` depends on nested `@angular-devkit/core@22.3.0`
- Nested `@angular-devkit/core@22.3.0` declares optional peer `chokidar@^6.0.0`
- Before the fix, the lockfile contained only `node_modules/chokidar@5.0.0`

### Whether the concern was reproduced

Yes. A clean install of the original backend sources in `node:22-bookworm-slim` failed with:

```text
npm error `npm ci` can only install packages when your package.json and package-lock.json or npm-shrinkwrap.json are in sync.
npm error Missing: chokidar@6.0.1 from lock file
```

Host npm 11 `npm ci --dry-run` did not fail on the same incomplete lockfile. The Docker image npm 10 client is the one that rejected the build.

### Exact root cause

The lockfile was incomplete for the dependency tree npm 10 computes. `@nestjs/schematics@12.1.0` pulls nested `@angular-devkit/core@22.3.0`. That package lists optional peer `chokidar@^6.0.0`. npm 10 resolved that optional peer to `chokidar@6.0.1` and then required a matching lockfile entry. The committed lockfile recorded only the root `chokidar@5.0.0` used by `@nestjs/cli`.

`chokidar` is a transitive optional peer of a NestJS development dependency. Adding it as a direct `package.json` dependency was unnecessary. The missing record belonged in the lockfile as a nested optional peer under `@nestjs/schematics`.

### Why `npm ci` failed

`npm ci` installs exactly the lockfile tree and refuses to proceed when the lockfile is out of sync with the tree that npm itself computes from `package.json`. npm 10 computed nested optional peer `chokidar@6.0.1` and found no lockfile package for it, so the install aborted before compilation.

`npm install` succeeds in that situation because it can add the missing package while installing. That is why the earlier verification image built, and why it was not a valid permanent fix. Reproducible Docker builds must keep `npm ci`.

Host npm 11 is more tolerant of this optional-peer omission, which hid the failure during local installs.

### How the lockfile was corrected

A full lockfile regeneration with Docker npm 10 did add the missing nested entry, and it also removed unrelated `libc` metadata from optional native packages. That extra rewrite was discarded.

The accepted correction restores the previous lockfile and inserts only this nested optional peer:

```text
node_modules/@nestjs/schematics/node_modules/chokidar@6.0.1
```

The new entry is marked `dev`, `optional`, and `peer`. It depends on `readdirp@^5.1.1`, which is already locked at `node_modules/readdirp@5.1.1`. Root `node_modules/chokidar` remains `5.0.0`. `backend/package.json` was left unchanged.

After that insertion, npm 10.9.9 `npm ci` in `node:22-bookworm-slim` installed 525 packages and completed Prisma generate.

### Files changed

- `backend/package-lock.json`: added the nested optional peer entry for `chokidar@6.0.1` (18 inserted lines)
- `docs/final-reliability-verification.md`: this report

Unchanged on purpose:

- `backend/package.json`
- `backend/Dockerfile` (`RUN npm ci` kept)
- `frontend-app/package.json` and `frontend-app/package-lock.json`
- `frontend-app/Dockerfile`

### Actual clean Docker build results

Both images were rebuilt with `--no-cache` from the original Dockerfiles.

| Build | Dockerfile | Install step | Result |
| --- | --- | --- | --- |
| Backend | `backend/Dockerfile` | `npm ci` | Succeeded. Image `orderflow-backend:latest` `fd4fffb6276b`. `npm ci` added 525 packages. `npm run build` and `npm prune --omit=dev` completed. |
| Frontend | `frontend-app/Dockerfile` | `npm ci` | Succeeded. Image `orderflow-frontend:latest` `912fc98c3209`. `npm ci` added 477 packages. Next.js production build completed, 23 routes. |

Backend `npm ci` printed existing audit findings: 2 moderate and 4 high during install, then 4 high after prune. No packages were upgraded for those findings.

Frontend `npm ci` printed existing ESLint peer-override warnings (`eslint@10.17.0` versus plugins that declare ESLint 9). The install still completed.

### Actual container startup and health results

Isolated verification used the existing healthy infrastructure containers and did not bind development ports 3000 or 3001.

Isolated resources:

- PostgreSQL database `orderflow_dockerfix`
- Redis DB `3`
- RabbitMQ vhost `orderflow-dockerfix`
- Host ports `3010` for the backend and `3011` for the frontend

`docker compose -f deploy/apps/docker-compose.yml --env-file .env config` and `docker compose -f deploy/infra/docker-compose.yml --env-file .env config` both succeeded. The isolated Compose project also rendered successfully with the physical profile.

Migrations were applied from the production backend image with `prisma migrate deploy`. All 14 migrations finished on `orderflow_dockerfix`.

Isolated Compose then started backend `--backend`, workers payment, digital, subscription, outbox, recovery, physical, and the frontend.

| Check | Observed result |
| --- | --- |
| Backend container | Healthy, `0.0.0.0:3010->3000` |
| `GET /api/v1/health/live` | HTTP 200, `{"status":"ok"}` |
| `GET /api/v1/health/ready` | HTTP 200, PostgreSQL, Redis, and RabbitMQ `up` |
| `GET /api/v1/health` | HTTP 200 |
| Frontend `/` | HTTP 200 |
| `--worker-payment` | `Worker started without HTTP server: payment` |
| `--worker-digital` | `Worker started without HTTP server: digital` |
| `--worker-subscription` | `Worker started without HTTP server: subscription` |
| `--worker-physical` | `Worker started without HTTP server: physical` |
| `--worker-outbox` | `Worker started without HTTP server: outbox` |
| `--worker-recovery` | Fulfillment recovery started, payment recovery started, then `Worker started without HTTP server: recovery` |
| `--all` | HTTP server listening; payment, digital, and subscription consumers started; outbox publisher started; payment and fulfillment recovery started. Physical consumption stayed off in the 31 December build; that observation is superseded because current `--all` also starts the physical consumer. |
| Isolated backend env | `POSTGRES_DB=orderflow_dockerfix`, `REDIS_DB=3`, `RABBITMQ_VHOST=orderflow-dockerfix` |

> **Historical setup note.** The isolated `orderflow_dockerfix` / Redis DB `3` / `orderflow-dockerfix` vhost and the `--all` physical-consumption observation in this table describe the 31 December verification build. Current configuration hardcodes RabbitMQ vhost `/`, current E2E uses shared `orderflow` and Redis DB `0`, and current `--all` starts the physical consumer as well as recovery (physical recovery gated by `PHYSICAL_RECOVERY_ENABLED`). The remaining `--all` statement in the limitations list below is likewise historical.

Development state after the isolated run:

- Development database `orderflow` still had 208 orders and 339 customers
- Development vhost `/` still had payment DLQ 33 and digital DLQ 9
- Development health live and ready remained HTTP 200
- Frontend on port 3001 remained HTTP 200
- Local backend `--all`, physical worker, and frontend watch processes were left running

The isolated Compose stack and the isolated `--all` container were stopped after the checks. Queues and volumes were left intact.

### Regression results after the fix

| Check | Result |
| --- | --- |
| Backend unit tests | 39 files, 255 tests, all passed |
| Isolated E2E tests | 30 files, 170 tests, all passed |
| Backend typecheck | Passed |
| Backend lint | Passed |
| Clean backend Docker build | Passed with original `npm ci` Dockerfile |
| Clean frontend Docker build | Passed with original `npm ci` Dockerfile |

### Remaining limitations

- **ACCEPTED LIMITATION**: host npm `11.20.0` can dry-run `npm ci` against an optional-peer lockfile omission that Docker npm `10.9.9` rejects. The committed lockfile now satisfies npm 10, which is the client used by the Dockerfiles.
- **ACCEPTED LIMITATION**: a full npm 10 lockfile regeneration would also rewrite unrelated `libc` fields. Those metadata differences were left out of the committed fix.
- Host `backend/node_modules` still contains leftover `chokidar@6.0.1` from the earlier investigation install. Development watch processes were kept running, so host `npm ci` was not executed.
- Existing backend audit findings and frontend ESLint peer warnings remain. They did not block `npm ci` or the image builds.
- `docker run --env-file .env` keeps the quotes around `FULFILLMENT_RECOVERY_CRON_EXPRESSION`. Compose strips those quotes. Isolated Compose startup used Compose, and that path started recovery successfully. The `.env` quoting was left unchanged.
- (Historical, superseded) At the time of this baseline, `--all` started every implemented worker except physical and physical consumption required `--worker-physical`. Current `--all` starts the physical consumer too; physical recovery remains gated by `PHYSICAL_RECOVERY_ENABLED`.

### Interview questions

1. **Why did `npm install` succeed when `npm ci` failed?**  
   `npm install` can update the installed tree and fill a missing optional peer. `npm ci` requires the lockfile to already describe the tree npm computed, including nested optional peers. The Docker build uses `npm ci` so the image install stays reproducible.

2. **Why was `chokidar` kept out of `package.json`?**  
   The application does not import `chokidar` directly. The missing package was an optional peer of nested `@angular-devkit/core@22.3.0` under `@nestjs/schematics`. Recording that nested optional peer in the lockfile restored `npm ci` without adding a direct dependency or upgrading NestJS packages.

**Status: FIXED**
