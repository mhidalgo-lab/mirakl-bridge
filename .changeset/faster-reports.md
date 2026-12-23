---
'mirakl-bridge': patch
---

The composite reports (`report_shop_health`, `report_orders_at_risk`, `report_what_changed`, `report_import_triage`) now send
their independent Mirakl requests side by side, up to `MB_CONCURRENCY`, so they wait for fewer round trips. The requests
and the answers are the same.
