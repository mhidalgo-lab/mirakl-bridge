---
id: P2-10
title: CLI management commands (local and remote)
status: todo
priority: medium
depends: [P2-09]
adr: []
---

## Scope

`mirakl-bridge serve`, `admin` subcommands against a local database or a remote server: init, instance, credential, workspace, grant, token, user, audit, key rotate.

## Acceptance

- [ ] `--json` output for scripts; secrets read from stdin or an env reference, never from argv
- [ ] Executable-docs check runs the guide commands
