---
'mirakl-bridge': minor
---

Optional query cache (`MB_CACHE=true`, off by default, ADR-0025): reference data, the catalog model and the shop list
are reused per credential for 2 to 10 minutes. Results that used it say so, with the age of the data.
