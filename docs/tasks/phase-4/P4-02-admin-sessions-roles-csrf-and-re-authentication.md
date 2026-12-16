---
id: P4-02
title: Admin sessions, roles, CSRF and re-authentication
status: done
priority: high
depends: [P4-01]
adr: [0022]
---

## Scope

Server-side sessions with caps per user, owner/admin/member roles, CSRF tokens, re-authentication for sensitive actions.

## Acceptance

- [ ] Only owners create, demote, disable or unbind administrators

## Done

`packages/auth/src/identity/session.ts` (cookie value, SHA-256 at rest, CSRF = HMAC of the session secret, recent
authentication), `packages/http-app/src/panel/middleware.ts` (`requireSession`, `requireRole`, `requireCsrf`,
`requireRecentAuth`, 120 requests a minute per session), sessions end with disable, demotion and erasure in the same
batch, at most 20 per person, idle and absolute limits, purged with the audit purge and the Worker cron (ADR-0021 budget
recounted: 43). Tests: `packages/http-app/test/panel-guards.test.ts`, `panel-signin.test.ts` (fixation, cap, expiry,
CSRF of another session, re-authentication, open-redirect refusals), `packages/storage/test/identity-contract.ts`.

The acceptance line "Only owners create, demote, disable or unbind administrators" is left open: create, demote and
disable are owner-only in the admin API since Phase 2 (`admin-resources.test.ts`), but no route unbinds an identity yet.
The unbind route arrives with the admin screens (P4-04) and must be owner-only for admins and owners.
