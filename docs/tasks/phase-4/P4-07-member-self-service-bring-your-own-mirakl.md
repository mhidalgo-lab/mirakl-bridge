---
id: P4-07
title: Member self-service: bring your own Mirakl key
status: done
priority: medium
depends: [P4-04, P2-13]
adr: [0006, 0022]
---

## Scope

A member stores their own shop key or token for a workspace that allows it; validated on save (P2-13); members see and revoke their devices.

## Acceptance

- [x] A member's key is only usable by that member

## Done

The `personal` mode resolves to the caller's own credential in the single access query (owner, instance and role must
agree, otherwise no credential is joined and the call answers `MB_WORKSPACE_UNAVAILABLE`). Keys are stored and deleted by
one operation (`packages/http-app/src/admin/personal-keys.ts`) shared by `PUT|DELETE
/admin/api/v1/workspaces/<id>/grants/<user>/key` and `/account/keys` (re-authentication required): sealed, probed,
replace and delete atomic with their audit rows (`personal-key.set`, `personal-key.delete`), 20 keys per person. Deleting a
grant or workspace, or erasing the person, deletes the keys in the same batch. Tests: `personal-workspace.test.ts` (also
run on D1) and `panel-account.test.ts`.
