---
id: P2-04
title: Access model and effective-permission resolver
status: todo
priority: high
depends: [P2-01, P2-03]
adr: [0006, 0013]
---

## Scope

Workspaces and grants. A grant names tool groups, the customer-data switch (ADR-0013) and, for operator connections, an optional shop allowlist. The resolver produces the frozen `ToolContext` for one call (`contextFor`).

## Acceptance

- [ ] Effective permission = workspace ∩ grant, computed in one storage round trip
- [ ] Shop allowlist: tools that take `shop_ids` are narrowed to it and refuse other shop ids before any request
- [ ] Marketplace-wide reference tools (hierarchies, attributes, value lists, reference data) stay available
- [ ] Single-record tools without a shop filter (`get_order`, `get_offer`) check the shop of the response and refuse on a mismatch or a missing shop (fail closed); nothing from the response is returned
- [ ] List tools that cannot be filtered by shop are hidden for that grant, never run unfiltered
- [ ] Each tool declares its shop-scope mode (filter, check, global, hidden); the catalogue test fails when one is missing
- [ ] Customer data stays off unless both workspace and grant allow it
- [ ] Table-driven tests for every combination
