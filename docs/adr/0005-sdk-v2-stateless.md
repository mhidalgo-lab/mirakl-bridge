# ADR-0005: MCP SDK v2, stateless, both protocol eras

- Status: accepted
- Date: 2026-12-11

## Decision

Use the MCP TypeScript SDK v2 (`@modelcontextprotocol/server`, `/client`). A fresh `McpServer` per connection in
stdio and per request over HTTP; no session state on the server. HTTP hosts answer both the current and the
previous protocol era.

## Consequences

Horizontal scaling and Workers need no session affinity. Anything that must persist across calls lives in shared
services (caches of completed values) or storage.
