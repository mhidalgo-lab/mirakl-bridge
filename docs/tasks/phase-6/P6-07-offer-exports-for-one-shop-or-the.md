---
id: P6-07
title: Offer exports for one shop or the marketplace
status: done
priority: medium
depends: [P6-01]
adr: []
---

## Scope

Read offers in bulk through the export APIs (delta since a date), paged and capped; asynchronous export uses MCP Tasks once P8-10 lands, a bounded poll before.

## Acceptance

- [x] Declared cost covers the poll; cap on rows returned

## Outcome

`list_offers` reads the synchronous OF51 delta (one request, `updated_from` required for the operator, at most 30 days back) or a seller's own offers (OF21, offset paging). The asynchronous export (OF52/OF53) starts with a POST and stays out of reach; there is no poll, so the cost is 1. MCP Tasks (P8-10) may carry it later.
