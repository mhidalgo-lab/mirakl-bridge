---
id: P5-08
title: Real-client compatibility matrix
status: doing
priority: high
depends: [P5-05]
adr: [0023]
---

## Scope

claude.ai web, Claude mobile, Claude Desktop, Claude Code, VS Code, Cursor, MCP Inspector.

## Acceptance

- [ ] Matrix in the docs with date and client versions

## Done so far

- Automated rows done (2026-12-17): the MCP TypeScript SDK client end to end (`packages/http-app/test/e2e/oauth-sdk-client.test.ts`: CIMD, DCR with a confidential client, refresh, concurrent refresh and replay, revocation) and the Worker flow on D1 (`apps/worker/test/oauth.test.ts`). The matrix row and `docs/dev/testing.md` describe them.
- Left for the maintainer (owner decision 4 of [phase 5](../../pending-decisions/phase-5.md)): the real-client rows (claude.ai web, Claude mobile, Claude Desktop, Claude Code, VS Code, Cursor, MCP Inspector), checked by hand with the steps in `docs/reference/compatibility.md`.
