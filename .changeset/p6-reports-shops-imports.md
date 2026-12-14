---
"mirakl-bridge": minor
---

Add `report_shop_health` (one shop or the worst N: orders waiting for acceptance, late shipments, open incidents, failed imports, offer count, who must act; operator only, up to 6 requests) and `report_import_triage` (recent failed or partly rejected imports, error lines grouped by reason with a next step per group; up to 8 requests). Both say which parts they read and which they could not (not granted, unavailable, partial, skipped for budget).
