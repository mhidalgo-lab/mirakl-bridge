---
"mirakl-bridge": minor
---

`MB_OUTPUT_SCHEMAS=true` sends an output schema for every tool in `tools/list`, for clients and programs that read structured results. Off by default, because it makes the list about 70 % larger. Works on stdio, `serve` and the Worker.
