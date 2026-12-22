---
id: P8-03
title: MCP Apps views
status: review
priority: low
depends: [P6-11]
adr: ["0033"]
---

## Scope

Interactive views where clients support them: order timeline, shop health chart, import errors table.

## Acceptance

- [x] Capability-gated with an operator switch; text output unchanged

## Notes

- `MB_VIEWS`, off by default. Views for `get_order`, `report_shop_health` and `report_import_triage`.
- A 2025-era client on stateless HTTP is never offered views (its capabilities are not repeated per request).
- To verify by the maintainer: the views in a real MCP Apps client, on stdio and against a team server.
