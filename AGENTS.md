# AGENTS.md

Rules for anyone changing this repository, human or coding agent. They hold unless an ADR in `docs/adr/` changes them.

## Map

| Path | What |
|---|---|
| `packages/core` | Everything domain and MCP: Mirakl REST client, auth, operation catalogue, tools, output contract, shared upstream gate, MCP Apps views (`views/`, `pnpm views:assets`; ADR-0033), telemetry export (ADR-0029). **Web runtime only.** |
| `packages/storage` | Records, schema, forward-only migrations and every query over a small `SqlDriver`. **Web runtime only.** |
| `packages/storage-sqlite` | The `node:sqlite` driver (Node). |
| `packages/storage-d1` | The Cloudflare D1 driver. **Web runtime only.** |
| `packages/auth` | Secret sealing (envelope encryption), master keys, device and admin tokens, the permission resolver. **Web runtime only.** |
| `packages/http-app` | The Hono app of the team server: MCP endpoints, token auth, limits, audit, pass-through, admin API, sign-in, sessions and panel routes, the opt-in public tool catalogue (ADR-0032). **Web runtime only.** |
| `packages/admin-ui` | The panel's rendering: Hono JSX components, auth pages, CSS and JS assets, CSP. Renders only. **Web runtime only.** `docs/dev/admin-ui.md` |
| `apps/cli` | `mirakl-bridge`, the published npm package: config, stdio, `doctor`, snippets, `keychain`, `serve`, `admin`. Bundles the packages above. |
| `apps/worker` | The team server on Cloudflare Workers + D1 (ADR-0019); its tests run under workerd (`--project worker`). Not published to npm. |
| `plugins/mirakl-bridge` | Claude Code plugin: `.mcp.json` (generated), commands, skills. |
| `site/` | The documentation site (GitHub Pages), built from `docs/`, the tool registry and the CLI help. Not published to npm, not in the image. `docs/dev/site.md` |
| `docker/` | Dockerfile of the team server image (distroless, non-root, read-only root); `pnpm smoke:docker`. |
| `live/` | Read-only checks against a real test instance (`MB_LIVE_*`), run by people with access. |
| `scripts/` | Repository checks, release, evals, smoke tests, `check:guide`. |
| `docs/` | Roadmap, architecture, ADRs, research, threat model, security inventories, guides, task files. |

Built (docs/ROADMAP.md): OAuth 2.1 for MCP clients (Phase 5, ADR-0023; off unless `MB_OAUTH=true`). In progress:
opt-in writes (Phase 7, ADR-0024; experimental, off unless every write switch is on).

## Commands

```sh
pnpm install
pnpm lint          # biome + runtime imports + SPDX + denylist + workflows + version sync
pnpm typecheck
pnpm test          # unit + in-memory MCP + stdio e2e, against the fake Mirakl instance
pnpm build && pnpm smoke:stdio && pnpm smoke:serve && pnpm check:package
pnpm site:build && pnpm site:check   # the documentation site (docs/dev/site.md)
pnpm check:guide   # runs every marked command of docs/guide/self-hosting.md (after pnpm build)
pnpm smoke:docker  # builds the image and tests it (skips without Docker locally; CI never skips)
pnpm eval:router   # free, deterministic tool-routing check
pnpm eval:llm      # manual model check of tool choice and injected text (docs/dev/evals.md)
pnpm docs:tools    # regenerate docs/reference/tools.md after changing a tool
```

## Hard rules

1. **Core is web-only** (ADR-0004). No `node:*`, `process`, `Buffer` or `require` in `packages/core/src`;
   `scripts/check-runtime-imports.ts` enforces it. Node-only code lives in `apps/`.
2. **Typed operations only** (ADR-0007). Every Mirakl call goes through an `Operation` made with `defineOperation`
   (GET, plus the write operations listed in ADR-0024; declared parameters, roles and body kind). No tool takes a raw
   path, URL or query string; values are validated before they reach a URL.
3. **No module-level request state.** Everything a call needs arrives in its frozen `ToolContext`. Caches shared
   across calls live in `SharedServices` and are keyed by credential.
4. **No secrets as tool arguments.** Credentials come from configuration only; the registry refuses secret-like
   argument names. Never log or echo a key, token or client secret: wrap it in `Secret` and use `hint()`.
5. **stdout is the protocol.** Logs go to stderr through the redacting logger.
6. **Every upstream string goes inside the envelope** (ADR-0008). Use `shapeResult`; never put order, product, shop
   or report text in a summary, note or error message outside an `<untrusted-data>` block. The hostile tests check
   every tool.
7. **Outbound requests only through `outbound.ts`**, only to the configured instance and the Mirakl authentication
   server (or a loopback test endpoint). No redirects followed; responses capped before parsing. There are two other
   outbound paths, both in `packages/auth`: the identity fetch of sign-in, only to the enabled identity providers
   (ADR-0022), and the client-metadata fetch of OAuth, only for a signed-in person, https only (ADR-0023). The CLI also
   calls a team server the person names (`admin --remote`; `doctor --server`, ADR-0034), with the same function. One
   more, in core and off unless `MB_OTEL=true`: telemetry export, only to the configured collector, https (loopback
   http allowed), bounded and dropped on failure, carrying only allow-listed names and numbers (ADR-0029).
8. **Declared cost is a ceiling** (ADR-0009). A tool's `cost` is the most upstream requests one call can make
   (retries and OAuth token exchanges spend the budget but are not counted in it); tests assert it.
9. **Writes are opt-in and approved by a person** (ADR-0024, superseding ADR-0010 for its operations). Only the
   write operations listed there exist. Every write tool is made with `defineWriteTool` and runs through the write
   runner (`packages/core/src/writes/runner.ts`): plan and preview, a person approves that one attempt (bound to the
   caller and the request's fingerprint), audit intent before and outcome after, daily limits, one attempt and never
   a retry. The registry refuses a write tool without the pipeline; writes are off unless every switch is on.
10. **Roles are explicit** (ADR-0006). Every tool declares the credential roles it supports (`operator`, `seller`);
    operator-only arguments are refused for seller connections before any request.
11. **No third-party references.** This is an open-source project: no names, identifiers, instance URLs, shop names,
    attribute codes, data or documents of any client, company, marketplace or other private project, in code,
    comments, fixtures, docs or commit messages. Fixtures use the invented marketplace in
    `packages/core/test/harness` ("Harbor Lane Market"). Platform facts go in `docs/RESEARCH.md` in our own words
    with public sources. `scripts/check-denylist.ts` checks against a private, gitignored term list
    (`.denylist.local`).

## Conventions

- Tools: `docs/dev/tool-conventions.md` (naming, vocabulary, descriptions, output, errors, cost, roles).
- Tests: `docs/dev/testing.md`. Every tool needs behaviour tests against `FakeMirakl`, an entry in the hostile test,
  and router eval cases.
- Decisions: a change to a hard rule or a public contract (tool names, arguments, output shape, env names) needs an
  ADR (`docs/adr/0001-tasks-and-adrs.md`). Work is tracked in `docs/tasks/`. The public contract is recorded in
  `docs/reference/contract.txt` and guarded by a test (ADR-0035).
- Commits: Conventional Commits, signed off (`git commit -s`, DCO). Add a changeset (`pnpm changeset`) for any
  change a user of the npm package would notice.
- Every source file starts with `// SPDX-License-Identifier: Apache-2.0`.
