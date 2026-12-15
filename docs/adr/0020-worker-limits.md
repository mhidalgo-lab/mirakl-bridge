# ADR-0020: Worker limits: plan presets, edge throttle and the exact limiter (Phase 3)

- Status: accepted
- Date: 2026-12-15

## Context

A Worker invocation has hard limits that depend on the Cloudflare plan: CPU time, subrequests (which include D1
queries), D1 queries per invocation and D1 rows per day. One tool call is one invocation, and a call that makes `n`
upstream requests also makes D1 queries for every one of them (the shared gate of ADR-0018). A budget that is fine on
Node can therefore fail on Free half way through a call. ADR-0019 left the plan presets, the unauthenticated-route
throttle and the exact limiter to later tasks; this ADR amends its list of settings and bindings.

## Decision

**`MB_PLAN`** (`free` or `paid`, default `free`) selects a preset. A preset fixes the platform limits it was derived
from and the per-call defaults and ceilings below. Free is the default because a Worker on the wrong plan fails at
random, and one on the cautious plan only serves fewer tools.

| | Free | Paid |
|---|---|---|
| `MB_CALL_BUDGET` default / ceiling | 5 / 5 | 20 / 100 |
| `MB_LIMITS_RESPONSE_BYTES` default / ceiling | 1 MiB / 1 MiB | 4 MiB / 16 MiB |

**Derivation.** Measured under workerd with `meteredD1`: a tool call with no upstream request makes 5 D1 queries, and
every upstream request adds 6 (backoff read, lease batch and count, the person's and the credential's window hits,
release), 7 when upstream answers 429 (the credential pause is stored). The first call of a token also records its use
(2 more). The budget is the largest `n` for which `5 + 2 + 7n` stays within the plan's D1 queries per invocation and
`5 + 2 + 8n` (the same plus one `fetch` per request) within its subrequests: Free 5 (D1 alone would allow 6), Paid
141, capped by ADR-0009's maximum of 100. The default of Paid stays ADR-0009's 20.

**Explicit settings may only tighten a preset.** `MB_CALL_BUDGET` or `MB_LIMITS_RESPONSE_BYTES` above the preset's
ceiling stops the boot with a message that names the setting, its value, the ceiling and the plan. Other `MB_LIMITS_*`
settings keep their ADR-0018 ranges.

**Hidden tools.** Tools whose declared cost exceeds the budget are not offered (ADR-0009). `whoami` names them and says
why: "the Free plan preset allows 5 upstream requests per call". Its structured output gains an optional
`budgetReason` string next to `callBudget` and `hiddenByBudget`; it is fixed text of the server (no upstream string),
absent when the host gives no reason (stdio and `serve` keep the old note about `MB_CALL_BUDGET`). Core's `ToolGrants`
and `BuildServerOptions` gain the optional `budgetReason`, and `AppConfig` the optional `budgetReason` that feeds it.

**Edge throttle (optional).** When the Worker has a Rate Limiting binding named `EDGE_RATE_LIMIT`, every request is
checked against it, keyed by `CF-Connecting-IP`, before the isolate boots and before any D1 query. Over the limit the
answer is 429 `MB_RATE_LIMITED` with `Retry-After: 10`. Without the binding, or without a client address, nothing
happens; if the binding fails the request goes on (every limit that matters is enforced behind it). The binding is
per Cloudflare location and approximate by design; the limits that people and credentials are held to stay in D1, and
hold across isolates (tested with two isolates sharing one database). For custom domains a WAF rate-limiting rule
does the same before the Worker runs (docs/guide/cloudflare-limits.md).

**Exact limiter (optional, off by default).** A SQLite-backed Durable Object class `CredentialLimiter`, exported from
the Worker's entry and bound as `LIMITER` (migration tag `v1`, `new_sqlite_classes`). When the binding is present, the
per-credential upstream gate (concurrency leases, per-operation pacing windows, per-person shares, the 429 pause) keeps
its state in one object per credential (`idFromName(credentialId)`) through the same `LimitStore` code over the
object's own SQLite, instead of D1. Per-person, per-device and authentication-failure limits stay in D1. Storage
failures fail closed exactly as for D1. The committed `wrangler.jsonc` has no binding; `cf:setup` adds it on request.

## Consequences

Two Worker settings or bindings join ADR-0019's list (`MB_PLAN`, and the optional bindings `EDGE_RATE_LIMIT` and
`LIMITER`). `AppDeps` gains the optional `gateStore`; `packages/storage` exports `createLimitStore` and
`LIMIT_TABLES`. A Free Worker serves fewer tools than a Node server by default (`report_shop_health`, `report_import_triage` and
`report_what_changed`, which declare a cost above 5, are hidden; `MB_PLAN=paid` serves them). A call to a tool that declares less than it needs is still stopped by the budget, never by
the platform. CPU time is not part of the derivation (it cannot be measured faithfully locally); it is measured on a
deployed Worker in P3-09.
