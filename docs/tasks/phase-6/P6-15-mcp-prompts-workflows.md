---
id: P6-15
title: MCP prompts (workflows)
status: done
priority: medium
depends: [P6-11, P6-12, P6-13]
adr: []
---

## Scope

Shop review, daily operations, incident follow-up, catalog import help; argument completion for connections and shops.

## Acceptance

- [x] Prompts fall back to basic tools when a report group is not granted

## Outcome

- Prompts `shop-review`, `daily-operations`, `incident-follow-up`, `catalog-import-help`, next to the three from
  phase 1. A prompt declares `uses` (required: it is listed only when all are granted) and `prefers` (report tools);
  `build(args, granted)` writes the report plan when they are granted and a plan of basic tools otherwise, and drops a
  step whose tool is not granted.
- Completion (`completable` from the MCP SDK): `connection` from the caller's configured connection names; `shop`
  from the shop list already cached by name resolution (P6-10), operator connections only. Completion never makes a
  request, so shop names complete only after a tool has resolved a shop name on that connection (cache lifetime).
  Values are cleaned of control characters, capped at 100 characters and 20 values.
- Decision to revisit: one bounded S20 read to warm the shop cache on first completion (costs a request per
  keystroke-burst; needs a rate guard).
