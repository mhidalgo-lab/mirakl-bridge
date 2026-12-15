---
id: P2-10
title: CLI management commands (local and remote)
status: done
priority: medium
depends: [P2-09]
adr: []
---

## Scope

`mirakl-bridge serve`, `admin` subcommands against a local database or a remote server: init, instance, credential, workspace, grant, token, user, audit, key rotate.

## Acceptance

- [x] `--json` output for scripts; secrets read from stdin or an env reference, never from argv
- [x] Executable-docs check runs the guide commands

## Done on branch `feat/p2-cli`

- `mirakl-bridge serve` (`apps/cli/src/serve/`): ADR-0018 environment (unknown `MB_*` names fail; the stdio and serve sets are separate), boot checks, a `node:http` adapter (no global Request/Response swap, socket address for the client address), audit purge at start and every 6 h, graceful SIGINT/SIGTERM.
- `mirakl-bridge admin <resource> <verb>` (`apps/cli/src/admin/`): `init`, `instance`, `credential` (add, list, show, remove, rotate-secret, validate), `workspace`, `grant`, `token`, `user`, `audit` (list, purge), `key` (generate, rotate). Tables by default, `--json` prints the API's JSON; lists follow every page. References by name (`--instance harbor`, `--user ada@example.com`) or id.
- Local target: the real admin Hono app runs in process (`adminApi(deps, services).request`), authenticated with a 10-minute admin token minted for the first enabled owner (audit row `cli.local-session`) and revoked when the command ends. Validation, owner rules, audit-first writes, the credential probe and the instance URL policy are therefore the API's own, with the same `MB_*` settings `serve` reads. Remote target: the same requests over https (`outboundFetch`, no redirects).
- Secrets: `--secret-stdin` (one line; no echo on a terminal) or `--secret-env NAME`; flags like `--secret`, `--api-key`, `--token` are refused. Tokens are printed once on stdout (`--token-only` for scripts).
- `pnpm smoke:serve` (built CLI, end to end over HTTP) and `pnpm check:guide` (runs the marked blocks of `docs/guide/self-hosting.md`) run in CI after `smoke:stdio`.
