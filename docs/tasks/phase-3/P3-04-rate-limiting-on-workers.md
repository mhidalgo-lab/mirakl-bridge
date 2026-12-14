---
id: P3-04
title: Rate limiting on Workers
status: todo
priority: high
depends: [P3-02]
adr: []
---

## Scope

D1-backed limiter for people, devices and per-credential Mirakl pacing; edge rate-limit rules for unauthenticated routes.

## Acceptance

- [ ] Limits hold across isolates (test with two isolates)
