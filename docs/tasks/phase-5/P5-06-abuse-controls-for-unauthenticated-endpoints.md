---
id: P5-06
title: Abuse controls for unauthenticated endpoints
status: done
priority: high
depends: [P5-03]
adr: [0023]
---

## Scope

Rate limits and caps for registration, authorize and token routes; edge rules on Workers; counters keyed with a secret.

## Acceptance

- [x] Operator view of refusals

## Done

Counters keyed with an HMAC of the address (`limitKeyFor`), per-client limits per address, shared fallback bucket without an address, at most one `oauth.refused` row per kind, address and minute; refusal counts of the last 24 h on `/admin/oauth`; edge rule in the Cloudflare guide. Tests: `packages/http-app/test/oauth-endpoints.test.ts`, `oauth-hardening.test.ts`, `panel-oauth.test.ts`. Review: `docs/security/phase-5-review.md`.
