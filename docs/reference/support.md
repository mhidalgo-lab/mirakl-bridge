# Support, versions and deprecation

The policy for people who use mirakl-bridge. The reasons and the full rules are in
[ADR-0035](../adr/0035-public-contract-and-support.md).

## Today (below 1.0)

- Only the latest release is supported. Fixes, security fixes included, ship in a new release, not as backports.
- A minor version can change names or behaviour. The changelog says so. Pin an exact version if that matters.
- 1.0.0 has no date. It waits for an external security review and for the checks against a real marketplace instance
  and real MCP clients that are still open.

## From 1.0.0

Nothing in this section applies before 1.0.0.

| Release line | Gets |
|---|---|
| Latest minor of the current major | every fix |
| Previous major | security fixes for 6 months after the next major is released |
| Anything older | nothing: upgrade |

Versions follow semantic versioning. Within one major, nothing below is removed, renamed or narrowed:

- tool names, their arguments and accepted values, result field names and error codes;
- prompt and resource names;
- environment variables, CLI commands and flags, `MB_CONFIG` keys;
- the admin API, the OAuth endpoints and scopes, the workspace address, the configuration export format;
- the Claude Code plugin's settings, commands and skills;
- the Docker image's user, port, volume, entrypoint, platforms and tag scheme.

A database written by any earlier release is upgraded in place by a newer server. It is never downgraded: to go back,
restore the backup you took before the upgrade ([self-hosting](../guide/self-hosting.md)).

Not covered: descriptions and other text written for the model, log text, the human-readable output of commands, the
panel's pages, internal packages, and **experimental features** (today: writes and MCP Tasks), which can change or go
in any release.

Also not frozen: the minimum Node.js version (it may rise in a minor release, only past a version Node.js itself no
longer supports) and telemetry names. Both changes get a changelog entry.

**Exception.** When a security fix, or an API that Mirakl removes, cannot keep the old behaviour, the change may ship in
a minor or patch release. It is as narrow as possible, with an ADR and a clear changelog entry.

## Deprecations

A deprecated name keeps working for at least one minor release and at least 3 months after the release that announces
it. It is removed only in a new major. The changelog entry starts with `Deprecated:` and names the replacement.

| Deprecated | Announced in | Use instead | Earliest removal |
|---|---|---|---|
| none | | | |

## Getting help

- A security problem: [report it privately](https://github.com/mhidalgo-lab/mirakl-bridge/security/advisories/new)
  ([SECURITY.md](../../SECURITY.md)).
- A bug or a question: an issue on GitHub. This is a volunteer open-source project with no response-time promise,
  apart from those of SECURITY.md (7 days to answer a report, time limits for vulnerable dependencies).
- Which clients and protocol versions were checked: [compatibility](compatibility.md).
