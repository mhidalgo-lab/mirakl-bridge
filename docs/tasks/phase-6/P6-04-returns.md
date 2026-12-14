---
id: P6-04
title: Returns
status: done
priority: medium
depends: [P6-01]
adr: []
---

## Scope

`list_returns` (and in `get_order`) where the instance has the returns API; degrade when disabled (L-104).

## Acceptance

- [x] 403/404 for a disabled API degrades to a note
