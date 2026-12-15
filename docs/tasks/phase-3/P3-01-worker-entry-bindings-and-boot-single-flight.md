---
id: P3-01
title: Worker entry, bindings and boot single-flight
status: done
priority: high
depends: [P2-18]
adr: [0004, 0012]
---

## Scope

`apps/worker`: bindings, configuration from vars and secrets, single-flight boot with failure backoff per isolate.

## Acceptance

- [x] No promise crosses a request boundary (test in workerd)

## Done

`apps/worker`: `src/env.ts` (settings, ADR-0019), `src/boot.ts` (`IsolateBoot`: completed values only, polling wait,
1 s → 60 s failure pause), `src/index.ts`, `src/scheduled.ts`. On Workers the in-process limiter never queues across
requests (`UNQUEUED_LIMITERS`). Tests: `apps/worker/test/boot.test.ts`, `worker.test.ts` (concurrent cold requests
through the Worker's own `fetch` export, each in its own request context).
