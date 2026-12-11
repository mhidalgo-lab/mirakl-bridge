# ADR-0004: Runtime-agnostic core, Hono for HTTP hosts

- Status: accepted
- Date: 2026-12-11

## Context

The same tools must run in stdio (Node), a self-hosted server (Node/Docker) and a Cloudflare Worker.

## Decision

`packages/core` uses web-standard APIs only (fetch, URL, Web Crypto, TextEncoder); no `node:*`, `process`,
`Buffer` or `require` (`scripts/check-runtime-imports.ts`). Hosts inject fetch, clock, random, logger and
storage. HTTP hosts (phases 2–3) share one Hono app in `packages/http-app`.

## Consequences

Node-only conveniences (file system, `node:sqlite`) live in `apps/` or host packages.
