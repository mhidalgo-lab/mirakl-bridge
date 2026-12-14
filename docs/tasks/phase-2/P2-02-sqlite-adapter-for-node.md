---
id: P2-02
title: SQLite adapter for Node
status: todo
priority: high
depends: [P2-01]
adr: [0012]
---

## Scope

`packages/storage-sqlite` on the Node built-in SQLite module; WAL, busy timeout, one writer.

## Acceptance

- [ ] Passes the shared storage contract suite
- [ ] Linux, macOS and Windows in CI (matrix outside pull requests)
