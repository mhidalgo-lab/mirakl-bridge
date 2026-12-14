---
id: P2-08
title: Audit log
status: todo
priority: high
depends: [P2-06]
adr: []
---

## Scope

One row per tool call: who, device, workspace, tool, argument names (not values), outcome, upstream request count, duration. Retention setting and purge.

## Acceptance

- [ ] No secret, no upstream text and no customer data in audit rows
- [ ] Purge command and retention default documented
