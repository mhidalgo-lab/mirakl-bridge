---
id: P2-02
title: SQLite adapter for Node
status: done
priority: high
depends: [P2-01]
adr: [0012]
---

## Scope

`packages/storage-sqlite` on the Node built-in SQLite module; WAL, busy timeout, one writer.

## Acceptance

- [x] Passes the shared storage contract suite
- [x] Linux, macOS and Windows in CI (matrix outside pull requests). Job added; the macOS and Windows runs are unverified until it runs on main.
