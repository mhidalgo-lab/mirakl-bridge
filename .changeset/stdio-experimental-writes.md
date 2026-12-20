---
'mirakl-bridge': minor
---

Experimental opt-in writes on stdio (ADR-0024). Off by default. Set `MB_WRITES=true` (or `writes: true` on a connection in `MB_CONFIG`) together with `MB_WRITES_EXPERIMENTAL=true` to offer the write tools, starting with `confirm_order_shipment`. Each write is shown with the exact change and sent only after you approve it in your client (MCP elicitation); a client that cannot show approvals makes write tools refuse. `MB_WRITE_LIMIT` (default 20) caps approved writes per day and `MB_WRITE_PRICE_CHANGE_PCT` (default 20) sets when a price change needs its own confirmation. `whoami` now says whether writes are on, how your client can approve them and how many are left today.
