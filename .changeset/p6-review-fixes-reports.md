---
"mirakl-bridge": patch
---

Review fixes for the Phase 6 reports, prompts and completion. `report_import_triage` no longer takes quadratic time on a long error-report line (input is bounded and digit masking is linear), degrades per import when one error report answers 403 or 404, and refuses an `updated_from` that does not parse. `report_what_changed` degrades the offers part when the export is over the size cap, does not re-check the 7-day window on cursor pages, and sorts by timestamp. `report_orders_at_risk` leaves out orders in terminal states from the incident part and counts distinct orders in its summary. `report_shop_health` accepts `shop_name` (cold cost now up to 8 requests). Prompts name only granted tools and arguments that exist, and shop-name completion values are limited to letters, digits, space and `& ' . , -` (60 characters at most).
