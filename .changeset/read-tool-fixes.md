---
"mirakl-bridge": patch
---

Fixes in the read tools:

- `report_orders_at_risk` also reads the newest orders waiting to ship, so orders due soon are no longer hidden behind a backlog of late ones. It says when more may be due than it counted. It now makes up to 5 Mirakl requests instead of 4.
- `list_threads` and `report_what_changed` accept a date without a time in `updated_from` for message threads; Mirakl refused it.
- Price imports with an operator credential need a shop: `list_product_imports`, `get_import_status` (new argument `shop_id`) and `report_import_triage` now ask for it instead of failing with an error from Mirakl.
- In `search_orders`, `list_shipments` and `list_returns`, a date without a time in `created_to` or `updated_to` now includes that whole day, as in `list_accounting_documents`. Before, the day itself was left out and a search for a single day found nothing.
- Every tool refuses a date that does not exist (month 13, 30 February) before any request.
- `diagnose_order` no longer calls an order in `SHIPPING` paid, and marks a shipping deadline within 24 hours as `attention`, as `report_orders_at_risk` does.
- `get_product_offers` counts a SKU given twice once.
- Clearer answers: an unknown hierarchy code, rejected import lines without an error report, an instance that refuses `AUTO_INVOICE_V2`, and `limit` staying the same between pages.
