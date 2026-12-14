---
id: P3-02
title: D1 adapter and shared migration runner
status: todo
priority: high
depends: [P3-01]
adr: []
---

## Scope

`packages/storage-d1` against the shared contract suite; one migration runner for SQLite and D1.

## Acceptance

- [ ] Access resolved in one D1 round trip
- [ ] Rows written per read call measured and bounded
