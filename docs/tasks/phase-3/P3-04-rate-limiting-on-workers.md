---
id: P3-04
title: Rate limiting on Workers
status: done
priority: high
depends: [P3-02]
adr: [0020]
---

## Scope

D1-backed limiter for people, devices and per-credential Mirakl pacing; edge rate-limit rules for unauthenticated routes.

## Acceptance

- [x] Limits hold across isolates (test with two isolates)
- [x] Edge rate-limit rules for unauthenticated routes (optional binding and a documented WAF rule; refused requests never reach D1)

## Done

`apps/worker/test/two-isolates.test.ts` runs the bundled Worker entry as two separate Workers (`vitest.config.ts`,
`miniflare.workers`) on one D1 database, with requests alternating between them: per-device and per-person limits, the
per-credential pacing window with each person's share, and the concurrency cap hold. `apps/worker/src/edge.ts` is the
optional `EDGE_RATE_LIMIT` Rate Limiting binding, checked before the isolate boots (`test/edge.test.ts` proves a refused
request touches no D1). The WAF rule and the binding are documented in `docs/guide/cloudflare-limits.md`; ADR-0020.
