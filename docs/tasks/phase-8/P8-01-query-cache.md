---
id: P8-01
title: Query cache
status: todo
priority: medium
depends: [P2-18]
adr: []
---

## Scope

Per-credential cache for reference data, hierarchies, attributes and shop lists; shared tier on Workers; single flight within a request only.

## Acceptance

- [ ] Cache hits say so in `meta`; TTL per operation
