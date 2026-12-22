---
'mirakl-bridge': minor
---

Experimental MCP Tasks, off unless `MB_TASKS=true` (stdio and `serve`): a client that declares the
`io.modelcontextprotocol/tasks` extension gets the offer export and the composite reports as tasks it can poll and
cancel (ADR-0030). Not on the Cloudflare Worker. `serve` migrates its database to schema version 7.
