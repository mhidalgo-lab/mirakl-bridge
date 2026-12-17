---
id: P5-04
title: Consent screen and device handling
status: done
priority: high
depends: [P5-01]
adr: [0023]
---

## Scope

Consent names the workspace, the role and the tool groups; each consent creates a device; optional remembered read consent.

## Acceptance

- [x] Client names cannot impersonate another client

## Done

Consent page (`packages/admin-ui/src/screens/oauth.tsx`): the verified host beside the sanitised name, DCR apps flagged, no logos; single-use sealed request bound to the session; each approval is a device (a `tokens` row with `oauth_client_id`), replacing the person's earlier device of the same app and workspace. Tests: `packages/admin-ui/test/oauth.test.tsx`, `packages/http-app/test/oauth-authorize.test.ts`, `oauth-hardening.test.ts`. Review: `docs/security/phase-5-review.md`.
