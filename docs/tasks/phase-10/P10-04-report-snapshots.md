---
id: P10-04
title: Report snapshots and comparison
status: todo
priority: medium
depends: [P9-08]
adr: []
---

## Scope

Keep one report result for a short time, so that its pages do not shift while someone works through it, and compare two
of them: what is new, what is gone, what was only sampled differently.

## Limits

- This **stores marketplace data**, which the server otherwise does not do. Opt-in per workspace, sealed like task
  results, a short fixed lifetime, deletion on request, a size cap. Never customer data.
- Reading one needs the same access as making it: shop scope and grants are checked again.
- A comparison says "not read" where coverage differs. It never reports a change it cannot tell from sampling.
- Not a history or analytics store.

## Open questions

- Is there demand? Exact counts and coverage may be enough.
- Extend the `tasks` table, or a table of its own.

## Acceptance

- [ ] ADR and data protection page before code
- [ ] Tests for narrowed grants, revoked people and expiry
