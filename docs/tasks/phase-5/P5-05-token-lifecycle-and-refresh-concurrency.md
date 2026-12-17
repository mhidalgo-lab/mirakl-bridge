---
id: P5-05
title: Token lifecycle and refresh concurrency
status: done
priority: high
depends: [P5-01]
adr: [0023]
---

## Scope

Expiry, rotation, revocation, idle expiry, concurrent refreshes from real clients.

## Acceptance

- [x] Refresh replay revokes the family

## Done

Access 1 h, refresh rotated on every use (30 days, capped by the 90-day device), 30-second grace returning the same pair for concurrent refreshes, replay after it revokes the family, RFC 7009 revocation. Tests: `packages/storage/test/oauth-contract.ts` (SQLite and D1, concurrency), `packages/http-app/test/oauth-token.test.ts`, the SDK suite and `apps/worker/test/oauth.test.ts`. Review: `docs/security/phase-5-review.md`.
