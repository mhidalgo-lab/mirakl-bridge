---
id: P8-06
title: Client integrations
status: doing
priority: medium
depends: [P1-06]
adr: [ADR-0034]
---

## Scope

Snippets and guides for VS Code/Copilot, Cursor, Windsurf, Codex and others; plugin skills that pick one server when several are connected; plugin setup mode when no credential is set.

## Acceptance

- [x] Plugin version kept in step with the npm package

## Notes

- Built: snippets for nine clients, local and remote (`config snippet <client> [--remote [url]]`), shared with the
  panel; `docs/guide/clients.md`; setup mode in the server for an address without a credential.
- Waiting for the next npm release: the plugin part (the skills that pick one server and set the plugin up, and the
  optional API key that lets the plugin reach setup mode). The plugin on `main` is live when merged but pins the
  published package, which has neither setup mode nor keychain references. It is on the branch `feat/p8-plugin`.
- Open, for the maintainer: no entry was tried in a real client (`docs/reference/compatibility.md`, "to verify").
