---
id: P6-08
title: Accounting documents (read-only)
status: todo
priority: low
depends: [P6-01]
adr: []
---

## Scope

List invoices and credit notes per shop and period; no download, no payment operation (non-goal stays). A new `accounting` tool group, off by default per connection, workspace and grant, like customer data (ADR-0013); needs an ADR because it adds a group and a setting.

## Acceptance

- [ ] ADR for the `accounting` group and its switch (stdio env, workspace, grant)
- [ ] Off unless enabled at every level; `whoami` says whether it is on
- [ ] Hostile tests cover document labels and party names
