---
id: P6-06
title: Offer imports and stock/price import status
status: todo
priority: high
depends: [P6-01]
adr: []
---

## Scope

Generalise imports: `list_imports` / `get_import_status` cover product, offer and operator synchronisation imports with one `kind` argument, reading whichever report the status names.

## Acceptance

- [ ] Existing tool names stay; new kinds behind the same contract
- [ ] Router evals updated
