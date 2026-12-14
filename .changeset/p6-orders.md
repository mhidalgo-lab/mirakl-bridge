---
"mirakl-bridge": minor
---

`get_order` now shows open incidents (with their reason code), refunds and cancellations per line, and decodes order and line custom fields against their definitions; `include_documents` adds order document metadata (never the files) and `include_returns` adds the returns of the order. New tool `list_returns` lists customer returns by purchase, state or date, and says so when the instance has no returns API. `diagnose_order` says who must act on an open incident.
