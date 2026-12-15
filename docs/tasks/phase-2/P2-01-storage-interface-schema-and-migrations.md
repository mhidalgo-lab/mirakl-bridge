---
id: P2-01
title: Storage interface, schema and migrations
status: done
priority: high
depends: [P1-06]
adr: [0012]
---

## Scope

`packages/storage`: a runtime-free interface (users, instances, credentials, workspaces, grants, device tokens, audit rows, counters) with forward-only migrations shared by every adapter.

## Acceptance

- [x] Schema and migrations versioned; a migration test runs every step from empty
- [x] No `node:*` in the package (runtime check extended)
- [x] Keyset paging on every list method
