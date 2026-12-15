# ADR-0019: Cloudflare Worker contracts (Phase 3)

- Status: accepted (scheduled jobs are extended by [ADR-0021](0021-worker-operations.md): two Cron Triggers, rotation steps)
- Date: 2026-12-15

## Context

Phase 3 serves the team server of ADR-0018 from a Cloudflare Worker with D1 (ADR-0012). Its bindings, settings,
start-up behaviour and scheduled jobs are contracts for people who deploy it and for the setup script. A Worker
isolate serves many requests, but a promise created in one request cannot be awaited in another (L-201), and limits
that must hold across isolates live in storage (L-202).

## Decision

**Packages.** `apps/worker` (web runtime, not published to npm) is the Worker: `fetch` and `scheduled` exports over the
unchanged `packages/http-app`. `packages/storage-d1` (web runtime) is the `SqlDriver` on D1: `all`, `run`, `batch` (D1's
atomic batch) and a no-op `close`; it keeps no state between calls. Every query and migration is the shared one of
`packages/storage`; the runner is `storage.migrate()` on both drivers.

**Bindings.** One D1 database bound as `DB`. Nothing else is required.

**Settings.** Secrets: `MB_MASTER_KEY` (required) and `MB_MASTER_KEY_PREVIOUS`, same format and meaning as ADR-0018.
Vars: `MB_PUBLIC_URL` (required), `MB_ALLOWED_INSTANCE_DOMAINS`, `MB_AUDIT_RETENTION_DAYS`, `MB_PASS_THROUGH`,
`MB_CALL_BUDGET`, `MB_CONCURRENCY`, `MB_LIMITS_DEFAULT_ROWS`, `MB_LIMITS_MAX_ROWS`, `MB_LIMITS_RESPONSE_BYTES`,
`MB_LIMITS_TIMEOUT_MS`, `MB_LOG_LEVEL`, and for tests only `MB_TEST_MODE` and `MB_TEST_ENDPOINT`. The `serve`-only
settings `MB_DATABASE`, `MB_LISTEN`, `MB_TRUSTED_PROXIES` and `MB_ALLOW_PRIVATE_ADDRESSES` are refused with the reason;
any other unknown `MB_*` name is refused with the list of valid ones. Vars may be JSON numbers or booleans.

**Client address.** The `CF-Connecting-IP` header, which Cloudflare sets on every request that arrives through its edge
(workers.dev or a custom domain), overwriting a client's own value. Nothing else is read. It is absent when the zone's
"Remove visitor IP headers" transform is on, and a Worker calling this one through a service binding sets its own
headers: in both cases the authentication-failure limit has no trustworthy address and never blocks (the first such
request of an isolate logs a warning). Do not bind this Worker to other Workers.

**Outbound requests.** The platform `fetch`, wrapped as on Node so redirects are never followed. There is no DNS check
of instance hosts (`resolvesToPrivate` is absent); the literal-address rules of P2-15 still apply and a Worker cannot
reach private networks.

**Boot.** Each isolate boots once, on its first request: settings, master key, D1 storage, `migrate()`, the app. Only
completed values are kept; a request that arrives during another request's boot waits by polling a plain field for at
most 2 s and then boots by itself, so no promise crosses a request boundary. A failed boot answers 503
`MB_SERVER_BUSY` with `Retry-After` and no detail; the reason (setting names, never values) goes to the Worker log;
the next attempt waits 1 s, doubling to 60 s. Only the newest boot attempt of an isolate may set its state: a slow,
stale attempt that fails late never replaces a newer good runtime. Unlike `serve`, boot does not open every stored secret or resolve
instance hosts: that would cost CPU and D1 reads on every cold start. Policy is checked on every request, as on Node.

**In-process limiter.** On the Worker no request waits in an in-process queue for another request (`AppDeps.queueAcrossRequests:
false`, core `UNQUEUED_LIMITERS`); the per-credential concurrency cap is the shared gate's leases in D1. A burst above
the cap waits by polling D1 every 300 ms for at most 3 s, then gets `MB_RATE_LIMITED` (limit `concurrency`), where
`serve` would queue it in-process. Because a cancelled invocation may never release its lease, a lease lives the upstream
request timeout plus 15 s (`AppDeps.gate`), not the 90 s of `serve`.

**Work after the response.** The app hands the request's own work to `ctx.waitUntil`, so a call that outlives its
response (a timeout's 504, or a client that went away) still releases its lease and writes its audit rows. The OAuth
token cache is per isolate: a cold start of many isolates makes one token exchange each, within the shared `AUTH`
pacing of the credential.

**Scheduled jobs.** A Cron Trigger runs the audit retention purge and the purge of expired limit rows, in batches of
500 and at most 10 per kind and run; what is left waits for the next run.

## Consequences

Core gains the `LimiterSource` interface (what `SharedServices.limiters` needs) and `UNQUEUED_LIMITERS`, and its log
redaction now also removes this server's own `mbd_`/`mba_` tokens from free text; `AppDeps` gains `queueAcrossRequests`
and `gate`. The Phase 2 HTTP suites run unchanged on D1 under workerd (P3-06). Later Phase 3 tasks
add settings to this list (plan presets, the setup script, the exact limiter) by amending it in their own ADR.
