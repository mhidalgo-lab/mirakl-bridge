---
id: P6-10
title: Shop name resolution with per-credential cache
status: done
priority: high
depends: [P6-09]
adr: []
---

## Scope

Accept a shop name where a shop id is taken; fuzzy match over the shop list, cached per credential; ambiguous names return candidates instead of guessing.

## Acceptance

- [x] Resolution cost counted in the declared cost

## Outcome

`tools/shops/resolve-shop.ts`: reads S20 (max 100 per page, at most 2 pages, so 200 shops), caches id and name pairs in
`metadataCache` per `credentialId`, matches exact, prefix, contains, then token overlap. One match gives the id; several
return the candidates as a normal result inside an envelope; none is `MB_NOT_FOUND` without quoting the name. The cost of
`search_orders`, `get_product_offers`, `list_offers`, `list_product_imports` and `list_accounting_documents` is now 3, and
`get_shop` is 4 (base cost plus the 2-request cold-cache worst case).
