---
"mirakl-bridge": patch
---

The team server removes the preview and the request of a proposed write as soon as it is declined or sent, and those of
an expired one at the next purge. Before, they stayed until the row was deleted a day later.
