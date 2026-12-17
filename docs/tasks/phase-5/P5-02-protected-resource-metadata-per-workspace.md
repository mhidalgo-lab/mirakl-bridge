---
id: P5-02
title: Protected resource metadata per workspace
status: done
priority: high
depends: [P5-01]
adr: [0023]
---

## Scope

PRM documents and `WWW-Authenticate` per workspace endpoint.

## Acceptance

- [x] Audience mismatch refused

## Done

`GET /.well-known/oauth-protected-resource/w/<slug>/mcp`, `WWW-Authenticate` with `resource_metadata` on MCP 401s, OAuth access tokens bound to one workspace. Tests: `packages/http-app/test/mcp-oauth.test.ts` (audience mismatch answers the same 401 as an unknown token). Review: `docs/security/phase-5-review.md`.
