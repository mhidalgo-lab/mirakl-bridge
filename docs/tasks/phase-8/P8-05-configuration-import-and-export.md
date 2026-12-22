---
id: P8-05
title: Configuration import and export
status: done
priority: low
depends: [P2-18]
adr: [31]
---

## Scope

Export and import connections, workspaces and grants (secrets re-sealed under a passphrase).

## Acceptance

- [x] Import capped and validated

## Notes

`admin config export|import` (ADR-0031), local database only: no admin API or panel route, so a Worker's configuration
cannot be exported or imported this way.
