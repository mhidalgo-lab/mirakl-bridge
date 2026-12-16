---
id: P4-04
title: Admin screens
status: todo
priority: high
depends: [P4-03]
adr: [0022]
---

## Scope

Instances, credentials, workspaces, grants (tool groups, customer-data switch, shop allowlist picker fed by `list_shops`), device tokens, users.

## Acceptance

- [ ] Keyset paging on every list; list cost does not grow with the number of users

## Done: resources (instances, credentials, workspaces, grants)

Screens under `/admin/instances`, `/admin/credentials`, `/admin/workspaces` (with grants as sub-pages), in
`packages/http-app/src/panel/screens/resources.ts` and `packages/admin-ui/src/screens/resources.tsx`. Every change calls a
shared operation of `packages/http-app/src/admin/` (`createInstance`, `createCredential`, `replaceSecret`,
`updateWorkspace`, `createGrant`, ...), so the REST API and the panel have one role check, one validation and one audit
row. The shop picker reads one page (at most 100) of `list_shops` through the workspace's stored operator credential
(`listWorkspaceShops`); ids are the stored value and names are escaped, cleaned, capped labels. Tests:
`packages/http-app/test/panel-resources.test.ts`, `packages/admin-ui/test/resources.test.tsx`: keyset paging on instances,
shared credentials, workspaces and grants, and a query-count test showing the workspace and grant pages cost the same
with 150 more users. The status and the acceptance box stay open until the people, tokens and users screens of this task
are merged.
