---
id: P6-03
title: Incidents, refunds and cancellations in orders
status: done
priority: high
depends: [P6-01]
adr: []
---

## Scope

Extend `get_order` / `diagnose_order` with open incidents, refunds and cancellations per line; `search_orders` filter for orders with an open incident.

## Acceptance

- [x] `diagnose_order` names who must act on an open incident (L-103)
