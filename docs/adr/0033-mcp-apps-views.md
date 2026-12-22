# ADR-0033: MCP Apps views (Phase 8)

- Status: accepted
- Date: 2026-12-22

## Context

Some clients can show an interactive view next to a tool result (the `io.modelcontextprotocol/ui` extension, "MCP
Apps", specification 2026-01-26). P8-03 asks for an order timeline, a shop health chart and an import errors table,
with an operator switch, capability gating and unchanged text output. A view runs HTML in the user's client and draws
data written by sellers, customers and integrations.

## Decision

**Switch.** `MB_VIEWS` (default off) on stdio, `serve` and the Worker. It is one deployment-wide boolean: no
per-connection, workspace or grant setting, because a view shows nothing the tool result did not already give.

**Gate.** Views are offered to a request only when the switch is on **and** that request's client declared
`extensions["io.modelcontextprotocol/ui"].mimeTypes` containing `text/html;profile=mcp-app`. Otherwise every message
the server sends is what it sends without the switch. Capabilities come from the request's `_meta` envelope
(2026-07-28) or from `initialize` on a session (2025-era stdio). A 2025-era client on stateless HTTP (`serve`, the
Worker) has none on later requests, so it is never offered views: guessing would break the gate.

**What is added** for such a client:

- `tools/list`: `_meta.ui = { resourceUri, visibility: ["model"] }` on `get_order`, `report_shop_health` and
  `report_import_triage`, when the caller is offered them. `visibility` without `app` asks the host to refuse calls of
  these tools made by a view.
- `resources/list` and `resources/read`: `ui://mirakl-bridge/order-timeline`, `/shop-health` and `/import-triage`,
  with `_meta.ui` declaring empty CSP domain lists.

No new tool, argument, description, output field or server capability. Tool results are not touched: a view draws the
`structuredContent` the client already has.

**The views** are static documents with no data in them. Script and style are inline, and each document's own
Content-Security-Policy allows exactly those two by SHA-256 and nothing else (`default-src 'none'`, no connect, image,
base or form target). Values reach the page through `textContent` and DOM construction only. A view has no link and no
control that acts; it takes messages from the embedding window only; it sends `ui/initialize`,
`ui/notifications/initialized`, `ui/notifications/size-changed` and answers to `ping` and `ui/resource-teardown`,
nothing else. It never calls a tool, sends a chat message, updates the model context or opens a link. A notification
that arrives before the host has answered `ui/initialize` is ignored; a refused `ui/initialize` is said.

**A view does not look more complete than the result.**

- Every cap is said where it cuts: the timeline draws 20 seller orders, and 200 events and 200 open incidents per
  order; a table or bar chart draws 200 rows.
- Entries that name no order of the result (a return without an `order_id`) are drawn under "Other".
- A report with any coverage row other than `read` starts with a warning, calls scores and counts lower bounds, and
  does not say that there is nothing. The same warning stands for a report that was cancelled or failed.
- A result that is not the report (several shops match a `shop_name`, a task handle, an error) is drawn as what it is.

**No SDK in the view.** `@modelcontextprotocol/ext-apps` is not a dependency: the views need five messages, the package
brings peers (React among them) and would put a third-party bundle inside the sandbox. The server side needs one
string comparison. The price is that we follow specification changes by hand.

**Server side.** The additions are SDK request middleware (`Server.use`, marked experimental in SDK 2.6) on the three
list and read methods, installed only when the switch is on. It keeps the registration of tools and resources as it
was, which is what makes "unchanged otherwise" hold.

**Code.** The sources are in `packages/core/views/`; `pnpm views:assets` embeds them into core (web runtime only, no
file reads), and `pnpm lint` checks that the generated module is current.

## Consequences

- With [MCP Tasks](0030-mcp-tasks.md) also on, `report_shop_health` and `report_import_triage` can be answered with a
  task instead of a result. Whether a host then feeds the finished result to the view is not verified.
- The CLI bundle and the Worker grow by about 29 KB each (about 6.5 KB gzipped), used only when the switch is on.
- Views are English and take only the light or dark theme from the host (not its
  colours or fonts, so nothing of the host's can load into the document).
- Customer data is in no view: the timeline does not draw it, even where the result carries it.
- Not verified in any real client. Which hosts offer the extension, over which protocol revision, is for the
  maintainer to check.
