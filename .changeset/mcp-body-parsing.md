---
"mirakl-bridge": patch
---

Team server: a request body that is not valid JSON is now always refused with a JSON-RPC parse error. Before, an authenticated client could put byte-order marks in front of a batch of calls and have it run as one request, past the refusal of batches and the per-minute limits.
