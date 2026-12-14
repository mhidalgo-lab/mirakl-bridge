---
id: P3-01
title: Worker entry, bindings and boot single-flight
status: todo
priority: high
depends: [P2-18]
adr: [0004, 0012]
---

## Scope

`apps/worker`: bindings, configuration from vars and secrets, single-flight boot with failure backoff per isolate.

## Acceptance

- [ ] No promise crosses a request boundary (test in workerd)
