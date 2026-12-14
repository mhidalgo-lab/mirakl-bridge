---
id: P6-07
title: Offer exports for one shop or the marketplace
status: todo
priority: medium
depends: [P6-01]
adr: []
---

## Scope

Read offers in bulk through the export APIs (delta since a date), paged and capped; asynchronous export uses MCP Tasks once P8-10 lands, a bounded poll before.

## Acceptance

- [ ] Declared cost covers the poll; cap on rows returned
