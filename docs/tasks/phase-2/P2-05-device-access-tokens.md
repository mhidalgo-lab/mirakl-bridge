---
id: P2-05
title: Device access tokens
status: todo
priority: high
depends: [P2-04]
adr: []
---

## Scope

Random, typed (`mbd_…`), hashed (SHA-256), shown once, bound to one user and one workspace; expiry, revocation, last-used time.

## Acceptance

- [ ] Constant-time lookup by hash; revoked or expired tokens refused with one generic error
- [ ] Per-user cap on live tokens
