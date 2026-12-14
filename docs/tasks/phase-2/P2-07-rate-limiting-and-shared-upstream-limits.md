---
id: P2-07
title: Rate limiting and shared upstream limits
status: todo
priority: high
depends: [P2-06]
adr: [0009]
---

## Scope

Pluggable limiter: per person, per device and per credential. Mirakl call-frequency limits are per API and shared by everyone using one credential, so the per-credential, per-operation-code limit lives in storage, not in the process.

## Acceptance

- [ ] Per-credential concurrency and per-API pacing hold across processes
- [ ] A 429 from Mirakl backs off every caller of that credential, not just the one that hit it
- [ ] Refusals name the limit and when to retry
