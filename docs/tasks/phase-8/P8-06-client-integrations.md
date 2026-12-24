---
id: P8-06
title: Client integrations
status: done
priority: medium
depends: [P1-06]
adr: [ADR-0034]
---

## Scope

Snippets and guides for VS Code/Copilot, Cursor, Windsurf, Codex and others; plugin skills that pick one server when several are connected; plugin setup mode when no credential is set.

## Acceptance

- [x] Plugin version kept in step with the npm package

## Notes

- The plugin part was held until the npm release that has setup mode: the plugin on `main` is live when merged and
  pins the published package. Merge it only after that release.
- Built: snippets for nine clients, local and remote (`config snippet <client> [--remote [url]]`), shared with the
  panel; `docs/guide/clients.md`; plugin skills `mirakl-servers` and `mirakl-setup`; setup mode for an address without
  a credential.
- Open, for the maintainer: no entry was tried in a real client (`docs/reference/compatibility.md`, "to verify"), and
  the plugin skills and setup flow were not tried in a session. The plugin's `.mcp.json` pins the released version;
  0.8.1 was started with empty settings on 2026-12-24 and served setup mode.
