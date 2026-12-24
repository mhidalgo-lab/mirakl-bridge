---
id: P9-12
title: Session termination
status: done
priority: low
depends: [P9-06]
adr: [39]
---

## Scope

Open rows of `docs/security/asvs-l2.md`: V7.4.4, V7.4.5.

## Risk

After an incident an owner can end sessions only person by person. The OAuth consent page and some error pages have
no sign-out control.

## Proposed change

- Owner action "end every session" (panel with re-authentication and confirmation, admin API and CLI: a new endpoint,
  so report it as a public contract change).
- Show the signed-in person and a sign-out button on the consent page. Check its `form-action` policy first.

## Acceptance

- [x] An owner can end all sessions, with an audit row
- [x] Every page that needs a session has sign-out

## Done

- Owner action "end every session": Users page, `POST /admin/api/v1/sessions/end-all`, `admin session end-all`; audit
  `session.revoke-all` in the same batch. The acting owner's session ends too (ADR-0039).
- Sign-out on the consent page, and on panel and OAuth error pages shown to a signed-in person.
- Evidence: `packages/http-app/test/end-all-sessions.test.ts` (Node and Worker), the storage contract (SQLite and D1),
  `apps/cli/test/admin-oauth.test.ts`, `e2e/panel.spec.ts`. The repository has no axe check; none was added.
