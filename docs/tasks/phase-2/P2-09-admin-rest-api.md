---
id: P2-09
title: Admin REST API
status: todo
priority: high
depends: [P2-04, P2-05, P2-08]
adr: []
---

## Scope

API-first management of instances, credentials, workspaces, grants, users and device tokens, with an owner/admin role split and an admin token for bootstrap.

## Acceptance

- [ ] Every mutation writes its audit row first and fails without it
- [ ] Owner-only actions: adding instances, credentials and admins
- [ ] Errors follow the same code/hint model as tools
