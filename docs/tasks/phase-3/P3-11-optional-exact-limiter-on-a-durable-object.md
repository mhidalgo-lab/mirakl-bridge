---
id: P3-11
title: Optional exact limiter on a Durable Object
status: doing
priority: low
depends: [P3-04]
adr: [0020]
---

## Scope

For teams sharing one operator credential heavily: a Durable Object per credential paces Mirakl calls exactly.

## Acceptance

- [x] Off by default
- [ ] `cf:setup` flag (P3-05)
- [ ] Measured on staging (the lead)

## Done

Built and tested; staging measurement and the setup flag remain. `CredentialLimiter` (`apps/worker/src/limiter.ts`,
exported from the entry) is a SQLite Durable Object per credential running the same `createLimitStore` code as D1;
`durableGateStore` plugs it into the upstream gate through `AppDeps.gateStore`, so the gate and `failClosed` are
unchanged. Present only with the `LIMITER` binding (never in the committed `wrangler.jsonc`). A call with one upstream
request costs the 5 fixed D1 queries instead of 11. Tests: `apps/worker/test-limiter/limiter.test.ts`
(project `worker-limiter`, binding from `test/wrangler.limiter.jsonc`): store semantics, one object per credential,
no gate rows in D1, the concurrency cap, fail closed. ADR-0020.
