---
id: P5-07
title: Admin: connected apps and devices
status: done
priority: medium
depends: [P5-04]
adr: [0023]
---

## Scope

List and revoke OAuth clients and devices; DCR switch.

## Acceptance

- [x] Members see their own devices

## Done

`/admin/oauth` (clients, disable and enable with re-authentication, the owner-only DCR switch, refusals), admin API `/admin/api/v1/oauth/*`, `admin oauth` CLI commands, OAuth devices in `/account` with their app. Tests: `packages/http-app/test/admin-oauth.test.ts`, `panel-oauth.test.ts`, `apps/cli/test/admin-oauth.test.ts`. Review: `docs/security/phase-5-review.md`.
