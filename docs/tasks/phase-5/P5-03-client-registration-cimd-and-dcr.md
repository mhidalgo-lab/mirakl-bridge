---
id: P5-03
title: Client registration: CIMD and DCR
status: done
priority: high
depends: [P5-01]
adr: [0023]
---

## Scope

Client ID metadata documents and dynamic registration (switchable), with abuse caps.

## Acceptance

- [x] Metadata fetch through a hardened outbound path; host allowlist optional

## Done

CIMD through `createClientMetadataFetch` (https only, no redirects, 5 s, 16 KiB, private-address check, optional `MB_OAUTH_CLIENT_HOSTS`, cached by max-age); DCR behind the owner switch, off by default, capped at 500 and 10 an hour per address. Tests: `packages/auth/test/oauth/client-fetch.test.ts`, `client.test.ts`, `packages/http-app/test/oauth-endpoints.test.ts`. Review: `docs/security/phase-5-review.md`.
