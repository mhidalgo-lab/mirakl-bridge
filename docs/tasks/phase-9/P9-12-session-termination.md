---
id: P9-12
title: Session termination
status: todo
priority: low
depends: [P9-06]
adr: []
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

- [ ] An owner can end all sessions, with an audit row
- [ ] Every page that needs a session has sign-out
