---
id: P2-05
title: Device access tokens
status: done
priority: high
depends: [P2-04]
adr: []
---

## Scope

Random, typed (`mbd_…`), hashed (SHA-256), shown once, bound to one user and one workspace; expiry, revocation, last-used time.

## Acceptance

- [x] Constant-time lookup by hash; revoked or expired tokens refused with one generic error (`mcp.ts`: `access` query, then `isLive` and `timingSafeEqualHex` again; every reason answers the same 401, tested for 13 reasons)
- [x] Per-user cap on live tokens (admin API, P2-09)

## Done so far

- Library (`packages/auth`): token format, hashing, bearer parsing, `isLive`, `timingSafeEqualHex`, TTL and per-user cap constants.

## Remaining

- Per-user cap check on create and the admin endpoints are P2-09 (other branch). Per-user cap: library constant exists (`MAX_LIVE_DEVICE_TOKENS_PER_USER`); the admin API, the panel and the OAuth consent enforce it (`packages/http-app/test/admin-resources.test.ts`).

## Done on branch `feat/p2-http-mcp`

- `Authorization: Bearer mbd_...` to hash to `storage.access(hash, slug, now)` (one round trip); the one 401 with `WWW-Authenticate: Bearer`.
- Refusals write an `auth` audit row (no token, no hash; the client address goes to the log only, the audit table has no column for it) and count against `rateLimits.authFailuresPerMinute` per client address (`AppDeps.clientAddress` supplied by the host); an address over the limit is refused with 429 before any token lookup. Without a client address nothing is blocked (a shared bucket would let one client lock everyone out); audit rows of refusals are throttled instead.
- `tokens.touch` at most once a minute per token and process (small TTL cache); a failure is logged and never fails the request.
