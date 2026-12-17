---
id: P5-05
title: Token lifecycle and refresh concurrency
status: doing
priority: high
depends: [P5-01]
adr: [0023]
---

## Scope

Expiry, rotation, revocation, idle expiry, concurrent refreshes from real clients.

## Acceptance

- [ ] Refresh replay revokes the family
