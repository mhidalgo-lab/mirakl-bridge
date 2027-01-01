---
id: P10-07
title: Access from identity-provider groups
status: todo
priority: low
depends: [P9-08]
adr: []
---

## Scope

Map groups of the identity provider to workspace grants, so that people get and lose access with their group. An admin
sees the effect before it applies.

## Limits

- Grants stay the only authorization: groups create and remove them, nothing else.
- A sync never silently widens shops, customer data, accounting or writes. Those need an admin's confirmation.
- Fails closed: an unreadable or missing group claim gives no new access. Removal ends tokens and sessions at once.
- Never removes the last owner.

## Open questions

- Groups from the sign-in token only, or SCIM too. Tokens change access only at the next sign-in.
- Providers without group claims (GitHub, consumer Google accounts).

## Acceptance

- [ ] ADR; threat model entry for a group renamed or taken over at the provider
- [ ] Preview and audit rows for every change
