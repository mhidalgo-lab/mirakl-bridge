---
id: P2-12
title: Authorization and isolation test suite
status: todo
priority: high
depends: [P2-06]
adr: []
---

## Scope

Cross-workspace, cross-user and shop-allowlist isolation tests over HTTP against the fake instance.

## Acceptance

- [ ] A device token for workspace A never reaches workspace B
- [ ] An operator grant narrowed to shops never returns another shop's order, offer or import
- [ ] Seller workspaces refuse operator-only arguments before any request
