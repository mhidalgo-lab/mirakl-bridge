---
id: P6-08
title: Accounting documents (read-only)
status: done
priority: low
depends: [P6-01]
adr: [17]
---

## Scope

List invoices and credit notes per shop and period; no download, no payment operation (non-goal stays). A new `accounting` tool group, off by default per connection, workspace and grant, like customer data (ADR-0013); needs an ADR because it adds a group and a setting.

## Acceptance

- [x] ADR for the `accounting` group and its switch (stdio env, workspace, grant)
- [x] Off unless enabled at every level; `whoami` says whether it is on
- [x] Hostile tests cover document labels and party names
