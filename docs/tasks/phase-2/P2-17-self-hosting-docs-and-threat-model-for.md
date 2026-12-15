---
id: P2-17
title: Self-hosting docs and threat model for serve
status: done
priority: medium
depends: [P2-10, P2-11]
adr: []
---

## Scope

Guide: install, first owner, workspaces, grants per role and shop, devices, backups, key rotation, upgrades. Threat-model section for serve.

## Acceptance

- [x] Every command in the guide runs in CI (executable docs): `pnpm check:guide` runs every marked block, including a background `serve`, curl calls and the remote admin CLI. Not run, and marked as such in the guide: npm install, Docker (the section is a placeholder until P2-11), client configuration, proxy configuration, the online `sqlite3` backup.
- [x] Threat-model section "Team server (`serve`)" with T12 to T26 in `docs/THREAT_MODEL.md`
