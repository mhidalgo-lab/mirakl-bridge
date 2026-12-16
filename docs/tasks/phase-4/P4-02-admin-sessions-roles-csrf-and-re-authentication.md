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

- [x] Only owners create, demote, disable or unbind administrators

## Done

`packages/auth/src/identity/session.ts` (cookie value, SHA-256 at rest, CSRF = HMAC of the session secret, recent
authentication), `packages/http-app/src/panel/middleware.ts` (`requireSession`, `requireRole`, `requireCsrf`,
`requireRecentAuth`, 120 requests a minute per session), sessions end with disable, demotion and erasure in the same
batch, at most 20 per person, idle and absolute limits, purged with the audit purge and the Worker cron (ADR-0021 budget
recounted: 43). Tests: `packages/http-app/test/panel-guards.test.ts`, `panel-signin.test.ts` (fixation, cap, expiry,
CSRF of another session, re-authentication, open-redirect refusals), `packages/storage/test/identity-contract.ts`.

The last acceptance line is proved by `packages/http-app/test/panel-people.test.ts` (P4-04, people screens): only owners
create, promote, demote, disable, erase or unbind admins and owners (an admin gets a fixed refusal, no change and a
`refused` audit row for every one of those actions); admins manage members only; the last enabled owner cannot be
disabled or erased through the panel; the panel refuses a change of one's own role; role changes, disabling, erasing and
unbinding end the person's sessions in the same batch. Unbinding is `POST /admin/users/<id>/unbind` in the panel and
`POST /admin/api/v1/users/<id>/unbind` in the API, one shared operation (`identity.unbind` audit row).
The admin API itself still lets an owner change their own role (the existing last-owner test relies on it); the
"cannot change one's own role" rule applies to the panel.
