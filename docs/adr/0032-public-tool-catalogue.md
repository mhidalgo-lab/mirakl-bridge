# ADR-0032: A public tool catalogue on the team server (Phase 8)

- Status: accepted
- Date: 2026-12-22

## Context

Registries and directories index an MCP server by connecting to it and asking `tools/list`. Every endpoint of the team
server needs a device or OAuth token (ADR-0018, ADR-0023), so they see nothing. The repository owner decided: an opt-in
setting on the team server, a separate endpoint, the generic catalogue only, never a workspace name, every call refused.

## Decision

**Setting.** `MB_PUBLIC_CATALOGUE` (default `false`), for `serve` and the Worker. When off, `/catalogue/mcp` is not
mounted and answers the same 404 as any unknown path.

**Endpoint.** `/catalogue/mcp`, Streamable HTTP, `POST` only, both protocol eras, no authentication. A separate path,
not a relaxed `/w/<slug>/mcp`: nothing on the authenticated endpoints changes.

**What it answers.** `initialize`, `server/discover`, `ping`, `tools/list`, `prompts/list`, `resources/list` and
`resources/templates/list` (empty); notifications get 202. `tools/call`, `prompts/get`, `resources/read`,
`completion/complete` and `subscriptions/listen` get a JSON-RPC error that says how to connect. Anything else is
"method not found". The server behind it has list handlers only: no tool handler, tool context, connection,
credential or call budget exists, and the route never reads storage, the keyring or an authorization header.

**What it lists.** The read tools of the default groups (`core`, `orders`, `offers`, `shops`, `catalog`, `imports`,
`diagnostics`, `messages`, `reports`) for both roles, described exactly as a workspace describes them, with the prompts
and static reference resources that go with them. Accounting and write tools are not named: they are opt-in (ADR-0017,
ADR-0024), so naming them would suggest what this deployment offers or could. The list depends on the release only,
never on the deployment's workspaces, roles, plan, budget or switches.

**Abuse controls.** Host and Origin checks as on every endpoint; request body at most 16 KiB; batches and unparsable
bodies refused before the SDK; 60 requests per client address and 600 per process or isolate per minute, counted in
memory, because a database counter would let a stranger spend the deployment's database allowance. On the Worker the
edge throttle of ADR-0020 runs first. The answers are built once per process and carry the protocol's cache hints
(`ttlMs` one hour, `cacheScope: public`). HTTP responses keep `cache-control: no-store` (they answer `POST`).

**stdio.** Unchanged. A registry that starts the npm package without settings sees the setup mode's tools, not this
catalogue.

## Consequences

- The name `mirakl-bridge` and the tool list are visible to anyone who can reach the server. The protocol requires a
  version in `serverInfo`; the catalogue sends the fixed word `catalogue`, because the release would tell strangers
  which fixes are missing. The tool list can still hint at it. A deployment that must not be identified keeps the
  setting off.
- The in-memory limits are per process or isolate and are approximate; a public address also wants the edge or proxy
  limit the guides describe.
- A tool added to a default group appears in the catalogue without further work.
