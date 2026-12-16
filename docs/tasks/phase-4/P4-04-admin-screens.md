---
id: P4-04
title: Admin screens
status: done
priority: high
depends: [P4-03]
adr: [0022]
---

## Scope

Instances, credentials, workspaces, grants (tool groups, customer-data switch, shop allowlist picker fed by `list_shops`), device tokens, users.

## Acceptance

- [x] Keyset paging on every list; list cost does not grow with the number of users (`panel-resources.test.ts` query-count test with 150 more users; `panel-people.test.ts` keyset paging of users and tokens)

## Done: resources (instances, credentials, workspaces, grants)

Screens under `/admin/instances`, `/admin/credentials`, `/admin/workspaces` (with grants as sub-pages), in
`packages/http-app/src/panel/screens/resources.ts` and `packages/admin-ui/src/screens/resources.tsx`. Every change calls a
shared operation of `packages/http-app/src/admin/` (`createInstance`, `createCredential`, `replaceSecret`,
`updateWorkspace`, `createGrant`, ...), so the REST API and the panel have one role check, one validation and one audit
row. The shop picker reads one page (at most 100) of `list_shops` through the workspace's stored operator credential
(`listWorkspaceShops`); ids are the stored value and names are escaped, cleaned, capped labels. Tests:
`packages/http-app/test/panel-resources.test.ts`, `packages/admin-ui/test/resources.test.tsx`: keyset paging on instances,
shared credentials, workspaces and grants, and a query-count test showing the workspace and grant pages cost the same
with 150 more users.

## Done

### People: users, identities, sessions, tokens

Screens `packages/admin-ui/src/screens/people.tsx`, routes `packages/http-app/src/panel/screens/people.ts`, tests
`packages/http-app/test/panel-people.test.ts` and `packages/admin-ui/test/people.test.tsx`.

- `/admin/users` (keyset paging; search by email prefix through the unique email index, in email order; filters by role
  and status), `/admin/users/new`, `/admin/users/<id>` (role, status, bound provider and email, live sessions, grants,
  token counts) with POSTs for role, disable, enable, erase, unbind and ending all sessions.
- `/admin/tokens` (keyset paging; filters by person, workspace and kind), `/admin/tokens/new` (a device token for a person
  with a grant, shown once with `SecretOnce`), `/admin/tokens/<id>` with revoke. Creating admin tokens stays CLI-only.
- Shared operations (`admin/users.ts`, `admin/tokens.ts`, context in `admin/ops.ts`): `createUser`, `updateUser`,
  `eraseUser`, `unbindUser`, `endUserSessions`, `createToken`, `revokeToken`; the REST routes call the same functions.
- New: `POST /admin/api/v1/users/<id>/unbind` and `mirakl-bridge admin user unbind --user EMAIL`; audit actions
  `identity.unbind` and `session.revoke`.
- Storage: `users.find` (prefix search and filters) and `sessions.listForUser`; no migration.
- The provider's subject is never shown: it is an opaque provider identifier that helps nobody in the panel, and the
  provider and email already say who is bound.
- Re-authentication: roles, disabling and enabling, erasing, unbinding, creating an admin or owner, revoking an admin token.
  Not required for ending sessions, creating a member, or device tokens.
- Not covered by a query plan test: filtering by role or status without an email prefix walks the creation-order index
  until a page is full, so a rare role in a very large table reads more rows than the page (the page size stays fixed).
