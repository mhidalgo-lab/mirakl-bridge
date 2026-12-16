---
id: P4-06
title: Connect page with client snippets
status: done
priority: medium
depends: [P4-03]
adr: [0022]
---

## Scope

Per-workspace snippets for Claude Code, Claude Desktop, VS Code, Cursor and others; creates a device token on demand.

## Acceptance

- [x] Token shown once; snippet tested against each client's config format

## Done

`/account` lists the person's workspaces (keyset paged); `/account/connect/<slug>` shows the MCP address and settings for
Claude Code, Claude Desktop (via `mcp-remote`), VS Code, Cursor, Windsurf and a generic form, built by pure functions in
`packages/admin-ui/src/snippets.ts` and tested by parsing each as its client's format (`snippets.test.ts`). A CSRF form
creates a device token through the admin API's storage path (10 live tokens, 90 days) and the POST's own response shows
it once; there is no redirect because it would carry the token in a URL. `/account/devices` lists and revokes one's own
tokens, `/account/sessions` lists one's own sessions and signs out the others. Tests: `panel-account.test.ts`.
