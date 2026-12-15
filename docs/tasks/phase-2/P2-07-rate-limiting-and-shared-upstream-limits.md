---
id: P2-07
title: Rate limiting and shared upstream limits
status: done
priority: high
depends: [P2-06]
adr: [0009]
---

## Scope

Pluggable limiter: per person, per device and per credential. Mirakl call-frequency limits are per API and shared by everyone using one credential, so the per-credential, per-operation-code limit lives in storage, not in the process.

## Acceptance

- [x] Per-credential concurrency and per-API pacing hold across processes
  - core done: `createUpstreamGate` over a `GateStore` (structurally the storage `LimitStore`) with keys `cc:`, `op:`,
    `bo:`; `callMirakl` enters it per attempt after the in-process slot; tested with two callers on one store.
    Remains: the SQL-backed store wiring in the server, per-person and per-device limits, tuning `operationPacing`.
- [x] A 429 from Mirakl backs off every caller of that credential, not just the one that hit it
  - core done: `gate.backoff` on every upstream 429, credential-wide (Mirakl does not say which limit was hit).
- [x] Refusals name the limit and when to retry (`MB_RATE_LIMITED`, `details.limit`, `details.retryAfterMs`, hint)

Default pacing (60 requests per 60 s per operation code and credential) is our own conservative figure: RESEARCH.md
has no per-API figure yet (**to-verify** on a live instance).

## Done on branch `feat/p2-http-mcp`

- The SQL-backed store is wired: `createSharedServices` builds the gate over `deps.storage.limits` once per app.
- Per-device (`d:<tokenId>`) and per-person (`u:<userId>`) per-minute limits before the server is built: 429, `Retry-After`, JSON `MB_RATE_LIMITED` with `limit` (`device` or `person`) and `retryAfterSeconds`. At most one audit row per token and minute for such refusals.
- Fail closed: a storage failure at the HTTP layer answers 503 `MB_SERVER_BUSY`; a storage failure inside the upstream gate becomes a tool refusal `MB_RATE_LIMITED` (`details.limit: "unavailable"`, retry after 5 s), logged, and nothing is sent to Mirakl.
- `operationPacing` tuning stays with the live verification (P2-18): the 60 per 60 s default is our own conservative figure.

## Review and audit fixes

- Fair share: `ToolContext.callerKey` (`u:<userId>` on the team server) reaches `UpstreamGate.enter(credentialId, operationCode, callerKey?)`; besides the per-credential window the gate enforces `uc:<credential>:<caller>:<code>` of `ceil(requests x share)` (`GatePolicy.share`, default 0.5; no limit without a caller, so stdio is unchanged). The refusal says "your share of ..." with `details.limit: "share"`.
- OAuth token exchanges enter the gate (operation code `AUTH`) before the request's own turn, never nested, so they are paced and counted.
- A real `Retry-After` pauses the credential for up to 120 s (`MAX_GATE_BACKOFF_MS`); `enter` still refuses, never waits, beyond `maxWaitMs`.
- The in-process `LimiterPool` keeps at most 1000 limiters; idle ones are evicted least recently used first, never one with work in flight.
- Anonymous authentication failures: at most one `token.refused` audit row per client address (one shared key for the route when there is none) per minute. The audit schema has no count field.
- Per-device and per-person limits count requests, which are now one message each.
