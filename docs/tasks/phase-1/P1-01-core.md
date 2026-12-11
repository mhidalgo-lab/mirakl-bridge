---
id: P1-01
title: Core: connections, auth, operations, client, output contract
status: done
depends: [P0-01]
adr: [0004, 0006, 0007, 0008, 0009]
---

## Acceptance

- [x] Connections with roles and auth kinds; OAuth client credentials with a token cache
- [x] Typed operation catalogue, GET only, role-aware URL building with validation
- [x] Client with budgets, retries, per-credential limiter, capped reads, no redirects, status mapping
- [x] Output contract and envelope; offset and page-token cursors
