---
id: P2-01
title: Storage interface, schema and migrations
status: todo
priority: high
depends: [P1-06]
adr: [0012]
---

## Scope

`packages/storage`: a runtime-free interface (users, instances, credentials, workspaces, grants, device tokens, audit rows, counters) with forward-only migrations shared by every adapter.

## Acceptance

- [ ] Schema and migrations versioned; a migration test runs every step from empty
- [ ] No `node:*` in the package (runtime check extended)
- [ ] Keyset paging on every list method
