---
'mirakl-bridge': patch
---

Fixes from the Phase 6 review of the tools and reports:

- `report_import_triage` refuses `shop_id` for seller connections, like every other operator-only argument.
- A report no longer fails as a whole when one part is rate limited, times out or gets a server error from Mirakl: the parts already read are kept and the failed part is marked `unavailable` in the coverage table.
- `report_what_changed` and `report_orders_at_risk` say, on later pages, that rows may shift between pages. `report_what_changed` checks its 7-day window on every call (with a short grace after the first page), applies `shop_ids` to the import parts too, and marks the offers count as not exact when the export was cut.
- `list_offers` pages the operator delta with a cursor.
- Date-times without a zone are read as UTC on every machine, and sent to Mirakl with a `Z`.
- `shop_name` finds shops in a grant limited to up to 100 shops by reading those shops, not the first 200 of the marketplace.
- `list_product_imports` with `kind` products refuses `cursor` before any request.
- A cursor made by hand can no longer ask for more rows than a tool's `limit` allows, and path values `.` and `..` are refused.
- With customer data off, attachment names in `get_thread` and document file names in `get_order` are hidden, like the rest of what a customer wrote.
