---
'mirakl-bridge': patch
---

The composite reports (`report_shop_health`, `report_orders_at_risk`, `report_what_changed`, `report_import_triage`) now send
their independent Mirakl requests side by side, so they wait for fewer round trips: up to `MB_CONCURRENCY` over stdio, one
less on a team server. The requests
and the answers are the same. A Worker at its default 4 MiB response cap still
reads one at a time, to bound its memory.
