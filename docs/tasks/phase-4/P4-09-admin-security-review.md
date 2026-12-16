---
id: P4-09
title: Admin security review
status: done
priority: high
depends: [P4-04, P4-07]
adr: [0022]
---

## Scope

Owner boundaries on every writer, CSRF coverage, session fixation, bounded storage writes per signed-in user.

## Acceptance

- [x] Findings fixed or filed

## Done

Focused review of `main...feat/p4-screens` (three source-only hunters and a code-review pass), written up in
[security/phase-4-review.md](../../security/phase-4-review.md): nine confirmed findings (A1 high, A2 and A3 medium, A4 to
A6 low, A7 to A9 info), all fixed before the phase closed, plus the non-security items of the code review. The owner
decided the one policy question (device tokens for someone else are owner-only, ADR-0022 amendment, decision 5 in
`docs/pending-decisions/phase-4.md`). Tests: `admin-device-tokens.test.ts` (A1, A9), `admin-credentials.test.ts` (A2),
`panel-review-fixes.test.ts` (A3, A5 to A8, sign-in bookkeeping, re-authentication return), `panel-account.test.ts` and
`apps/worker/test/limits-on-workers.test.ts` (A4), `packages/auth/test/identity/*` (A5, A6). Documented, not changed:
email binding trusts every enabled provider, the open setup page while no owner exists, admins widening grants within
ADR-0018; all three are in the threat model (T35) and the admin guide. Owner boundaries on every writer, CSRF on every
POST, session fixation and bounded writes per signed-in user are covered by `panel-guards.test.ts`,
`panel-people.test.ts`, `panel-resources.test.ts` and `panel-signin.test.ts`.
