---
"mirakl-bridge": patch
---

`report_what_changed` no longer calls a count exact when some rows have no readable date. Offers, shops, imports and threads whose date is missing or unreadable are left out of the count, named in the coverage table, and the count is marked as a lower bound. With `updated_to` in the past a note says that records are placed by their last update.
