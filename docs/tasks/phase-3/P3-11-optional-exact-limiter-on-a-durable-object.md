---
id: P3-11
title: Optional exact limiter on a Durable Object
status: done
priority: low
depends: [P3-04]
adr: [0020]
---

## Scope

For teams sharing one operator credential heavily: a Durable Object per credential paces Mirakl calls exactly.

## Acceptance

- [x] Off by default
- [x] `cf:setup` flag (P3-05): `--exact-limiter`
- [x] Measured on staging

## Done

`CredentialLimiter` (`apps/worker/src/limiter.ts`,
exported from the entry) is a SQLite Durable Object per credential running the same `createLimitStore` code as D1;
`durableGateStore` plugs it into the upstream gate through `AppDeps.gateStore`, so the gate and `failClosed` are
unchanged. Present only with the `LIMITER` binding (never in the committed `wrangler.jsonc`). A call with one upstream
request costs the 5 fixed D1 queries instead of 11. Tests: `apps/worker/test-limiter/limiter.test.ts`
(project `worker-limiter`, binding from `test/wrangler.limiter.jsonc`): store semantics, one object per credential,
no gate rows in D1, the concurrency cap, fail closed. ADR-0020.

Staging measurement (December 2026, Free plan account, bench Worker with `placement.region` near the database, ten
rounds of every tool, medians averaged over the tools; the Durable Object's own CPU is billed separately and not
included):

| | D1 limiter | Durable Object limiter |
|---|---|---|
| Wall time per call | 733 ms | 417 ms (−43%) |
| Worker CPU per call | 17.7 ms | 14.6 ms (−17%) |
| D1 queries, one upstream request | 11 | 5 |

Every call succeeded in both runs.

