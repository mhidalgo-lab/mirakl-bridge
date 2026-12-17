---
id: P5-01
title: OAuth 2.1 authorization server
status: done
priority: high
depends: [P4-10]
adr: [0023]
---

## Scope

Authorization code + PKCE, short-lived access tokens, rotating refresh tokens, audience bound to one workspace.

## Acceptance

- [x] Spec conformance tests; no implicit or password grants

## Done

`packages/http-app/src/oauth/` (metadata, authorize, token, revoke, register), `packages/auth/src/oauth/` (PKCE, parsers, tokens), `packages/storage/src/oauth.ts` + migration 4. Only authorization code + PKCE S256 and refresh; `unsupported_grant_type`/`unsupported_response_type` for the rest. Tests: `packages/http-app/test/oauth-*.test.ts`, `packages/auth/test/oauth/*`, the SDK-client suite `packages/http-app/test/e2e/oauth-sdk-client.test.ts`. Review: `docs/security/phase-5-review.md`.
