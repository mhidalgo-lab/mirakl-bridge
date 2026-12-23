# ADR-0035: Public contract and support after 1.0

- Status: accepted
- Date: 2026-12-23

## Context

1.0.0 is a promise about what will not change under people: agents that call tools, scripts that run commands, and
servers that are upgraded. ADR-0001 asks for an ADR when a public contract changes but does not say what the contract
is, how long an old name keeps working, or which versions get fixes. The owner set the windows on 2026-12-23. 1.0.0
waits for the external security review and for every open real-instance and real-client check.

## Decision

### What 1.0 freezes

Within one major version nothing below is removed, renamed or narrowed. Additions are allowed.

| Surface | Frozen |
|---|---|
| MCP tools | names, groups, roles, argument names, types, required arguments, accepted values and limits |
| Tool results | the field names of `structuredContent`, and the result metadata keys under `mirakl-bridge/` |
| Errors | the codes of tools and of the admin API (codes are only added) |
| Prompts and resources | prompt names and argument names; resource addresses |
| Environment variables | names of stdio, `serve`, `admin` and the Worker, and the values they accept |
| CLI | commands, subcommands, flags, the values a flag accepts, `--json` output (it is the admin API's) |
| Admin API | `/admin/api/v1` routes, request fields, response fields |
| HTTP for MCP clients | the workspace address `/w/<workspace>/mcp`, `/healthz`, the OAuth endpoints and scopes |
| Files | `MB_CONFIG` keys; the configuration export format: a newer release reads every earlier format version |
| Database | the upgrade path (below) |
| Claude Code plugin | its name, settings, commands and skills |
| Docker image | user 65532, port 8787, volume `/data`, the entrypoint (arguments replace `serve`), `MB_LISTEN` and `MB_DATABASE` defaults, the tags `X.Y.Z`, `X.Y` and `latest`, `linux/amd64` and `linux/arm64` |

**Database upgrade path.** Migrations are forward only and all of them are kept. A server upgrades a database written
by any earlier release, in one step. It refuses a database written by a newer one. Going back means restoring a backup.
The table layout itself is not a contract.

### What 1.0 does not freeze

- Descriptions, titles, instructions, and the wording and layout of the text a model reads.
- Log text, the human-readable output of commands, and the pages of the panel.
- Anything labelled experimental in the release in question (today: writes, ADR-0024, and MCP Tasks, ADR-0030).
- The `@mirakl-bridge/*` workspace packages. They are not published; only the `mirakl-bridge` package is.
- The database table layout, and how many upstream requests a tool needs (its declared cost).
- The minimum Node.js version. It may rise in a minor release, with a changelog entry, and only past a version that
  Node.js itself no longer supports.
- Telemetry metric, span and attribute names. They may change in a minor release, with a changelog entry.

### Breaking changes

A change is breaking when something that worked stops working or means something else: a removed or renamed name; a
new required argument; a value, range or length no longer accepted; a result field removed or changed in type or
meaning; a changed default that widens access or changes what is returned; a removed role; an error code that changes.
Breaking changes ship only in a new major version, with one exception.

**Exception.** When a security fix, or an API that Mirakl removes, cannot keep the old behaviour, the change may ship in
a minor or patch release. It is as narrow as possible, and comes with an ADR and a clear changelog entry. The
deprecation window below does not apply to it.

### Deprecation

A name that will go away keeps working for **at least one minor release and at least 3 months** after the release that
announces it, whichever ends later. It is then removed in the next major version.

To deprecate: an ADR; a changeset whose text starts with `Deprecated:` and names the replacement and the earliest
removal date; a row in [the support policy](../reference/support.md#deprecations); and, for a setting a person writes,
a warning (`DEPRECATED_SETTINGS` for `doctor --clients`, and a line on stderr where the server reads it). The snapshot
line stays until the removal.

### Support

From 1.0.0: the latest minor of the current major gets every fix. The previous major gets security fixes for 6 months
after the next major is released. Below 1.0 only the latest release is supported. Backports ship from `release/x.y`
branches ([releasing](../dev/releasing.md#backports)).

### The guard

`docs/reference/contract.txt` lists the contract one line per item, built from the registries in the code.
`apps/cli/test/contract.test.ts` fails when the code and the file differ and says that a removal or a narrowing needs
an ADR and a changeset. It runs with `pnpm test`, so in CI and before every release. Before 1.0 it keeps the same
discipline: the file changes on purpose.

It records the defaults that a schema or `DEFAULT_LIMITS` declares. Result fields and their JSON types come from
fixture calls of the read tools, not from a declared schema. The guard does not see the following; reviews cover them:

- result fields, or types of a field, that those calls never produce; results of write tools; what is inside the
  `mirakl-bridge/` metadata (only the two keys);
- which arguments a tool refuses for a seller connection (the `operatorOnly` lists in the handlers);
- custom validation rules (Zod refinements): the name, slug, e-mail and locale patterns; no repeated group or shop;
  `clientId` with `oauth2` only; secrets without spaces; "at least one field" in patches; page `limit` 1 to 100; the
  export format's `clientId` rule; and any check a handler makes itself;
- defaults applied in code rather than declared: a tool's own row or date defaults, and the defaults of environment
  variables, CLI flags and `MB_CONFIG` keys other than the limits above;
- accepted values of environment variables and of most CLI flags, and `--json` output;
- admin API response fields, and HTTP paths, parameters and scopes outside `/admin/api/v1` (MCP, OAuth, `/healthz`);
- what the plugin's commands and skills contain, and Docker image tags and platforms.

## Consequences

Renaming becomes expensive, so names are settled before 1.0. Adding a tool, argument or setting changes
`contract.txt`.
