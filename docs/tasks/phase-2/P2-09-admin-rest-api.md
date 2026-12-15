---
id: P2-09
title: Admin REST API
status: done
priority: high
depends: [P2-04, P2-05, P2-08]
adr: []
---

## Scope

API-first management of instances, credentials, workspaces, grants, users and device tokens, with an owner/admin role split and an admin token for bootstrap.

## Acceptance

- [x] Every mutation writes its audit row first and fails without it
  - the audit row is the first statement of the mutation's own batch (`MutationOptions.audit`); `audit.purge` appends its row first, then deletes. Refused attempts get a best-effort `refused` row.
- [x] Owner-only actions: adding instances, credentials and admins
  - also deleting them, replacing a secret, promoting/demoting admins and owners, admin tokens for other users, audit purge
- [x] Errors follow the same code/hint model as tools
- [x] Caps and guards are decided in the writing statement: live tokens (10 per user and kind, device and admin counted apart), the last enabled owner, and the sealed secret on `POST /credentials/:id/validate` (writes only `validation`, only while the secret is unchanged)
- [x] `POST /users/:id/erase` (owner only): revokes tokens, deletes grants, name `(erased)`, email `erased-<id>@invalid`, disabled; refused for the last enabled owner; audit rows keep only the user id
- [x] Turning `customerData` or `accounting` on (workspace or grant, on create or patch) needs an owner; turning off does not
- [x] Failed admin authentication is counted per client address (`aaf:<address>`, the same `authFailuresPerMinute` limit as the MCP route): 429 with Retry-After when blocked, plus one `auth` / `admin.token.refused` audit row per address per minute
- [x] `purgeAudit` also deletes expired limit windows, leases and back-offs
