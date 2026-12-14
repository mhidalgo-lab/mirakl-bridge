---
id: P6-16
title: MCP resources
status: done
priority: medium
depends: [P6-01]
adr: []
---

## Scope

Reference resources: order and line states, incident and refund reasons, import statuses and reports, API codes glossary, role differences.

## Acceptance

- [x] Generated from the same tables the tools use

## Done

Four static resources under `mirakl-bridge://reference/`: `orders` (states, incidents, refunds, cancellations),
`imports` (kinds, statuses, reports), `api-codes` (every defined operation, test-enforced) and `roles` (tools by
role, operator-only parameters). Incident, refund and return reason codes are per marketplace: the orders resource
points to `list_reference_data` (kind `reasons`) instead of listing codes. Import statuses had no table in the
tools, so `IMPORT_STATUS_MEANING` in `resources.ts` is the one source.
