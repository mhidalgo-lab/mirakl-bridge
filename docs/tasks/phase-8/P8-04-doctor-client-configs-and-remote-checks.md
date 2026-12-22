---
id: P8-04
title: doctor: client configs and remote checks
status: done
priority: medium
depends: [P1-06]
adr: [ADR-0034]
---

## Scope

Read client config files, check a remote server URL and device token, list deprecated settings.

## Acceptance

- [x] Read-only; never prints a secret

## Notes

- Built: `doctor --clients` and `doctor --server <url>` (threats T61, T62). The list of deprecated settings is data and
  empty: nothing is deprecated today.
- Not covered: VS Code profiles, Windows clients seen from WSL, clients not listed in
  `docs/reference/compatibility.md`. File places were taken from public documentation, not from installed products;
  Zed's settings folder and Claude Code's under `CLAUDE_CONFIG_DIR` are unconfirmed.
