# ADR-0012: Team hosting: self-hosted Node/Docker first, Cloudflare Worker second

- Status: accepted
- Date: 2026-12-11

## Context

Teams want one server with central credentials and per-person access instead of each person holding an operator
token.

## Decision

Phase 2 ships `mirakl-bridge serve` (same npm package; Docker image) with Streamable HTTP, SQLite storage,
per-person device tokens, credentials encrypted at rest (envelope encryption, master key outside the database),
per-person connection grants, pass-through mode and an audit log. Phase 3 ships the same Hono app on Cloudflare
Workers with D1 and OAuth 2.1, within Free-plan limits. Both reuse `packages/core` unchanged.

## Consequences

Core stays free of storage and auth concerns; hosts provide `contextFor`. Lessons L-200 onwards apply.
