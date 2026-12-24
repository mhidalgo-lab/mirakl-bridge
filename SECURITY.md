# Security policy

## Reporting a vulnerability

Please report vulnerabilities privately with
[GitHub private vulnerability reporting](https://github.com/mhidalgo-lab/mirakl-bridge/security/advisories/new) (the
**Report a vulnerability** button on the Security tab). Do not open a public issue.

Include what you found, how to reproduce it and what an attacker could do with it. You will get an answer within
7 days. Fixes for confirmed issues are released as soon as they are ready, with credit if you want it.

## Supported versions

The project is below 1.0: **only the latest released version** gets security fixes.

From 1.0.0 the latest minor of the current major gets every fix, and the previous major gets security fixes for
6 months after a new major. Details: [support policy](docs/reference/support.md).

To check what you installed: [verify a release](docs/guide/verify-release.md).

## Time limits for vulnerable dependencies

A known vulnerability in something the project ships is fixed **in a release** within these limits:

| Severity | A release with the fix, at most |
|---|---|
| Critical | 7 days |
| High | 30 days |
| Medium | 90 days |
| Low | with the next regular update |

**What they cover.** The third-party dependencies of the published npm package (those of the CLI and of the packages
bundled into it), the container image, and the base image it is built on. The severity is that of the advisory (GitHub
calls medium "moderate"). Development tools that are not shipped have no time limit. Findings in mirakl-bridge's own
code follow "Reporting a vulnerability" above.

**When the clock starts.** When a fix is available: the advisory is published **and** a version that contains the fix
can be installed. For the base image, that is when a rebuilt image with the fixed package is published. It stops when a
release of mirakl-bridge that contains the fix is published. Without a fix there is no date yet.

**Getting the fix.** A fix on `main` changes nothing for you: upgrade to the new release. npm resolves the dependencies
of our dependencies when you install, so a new install may already have a newer one; the image holds what was built.

**A missed limit, or an advisory that does not apply.** When a limit is missed, the maintainer records why, what you can
do meanwhile and when the fix is expected, in a public issue. When an advisory does not apply (the affected code cannot
be reached), its id goes under `audit.ignore` in `pnpm-workspace.yaml` with a comment that gives the reason.

**How it is checked.** Weekly, the [Security workflow](.github/workflows/security.yml) compares the advisories on the
dependencies of `main` and of the latest release with these limits and fails on an overdue one
(`scripts/check-advisories.ts`). It also scans the published image of the latest release, both platforms, and fails on
any critical or high finding that has a fix: the scanner gives no date, so this is stricter than the limits. The weekly
[Docker workflow](.github/workflows/docker.yml) does the same for an image built from `main`. Renovate proposes updates
every week, and security fixes without the three-day wait. Not checked automatically: medium and low findings in the
image (the weekly digest update brings them), and older releases.

## Scope

In scope: the `mirakl-bridge` npm package, the container image, the Cloudflare Worker, the Claude Code plugin, the
release files and everything in this repository, in particular:

**Local server and every tool**

- leaking a configured API key, token or OAuth client secret (logs, tool output, errors, client snippets, telemetry,
  exports);
- marketplace text (orders, offers, shops, threads, import reports) escaping the `<untrusted-data>` envelope, forging
  its markers, or running as markup or script in an MCP Apps view or a panel page;
- requests to hosts other than the configured instance, the Mirakl authentication server, the telemetry collector when
  one is configured and, on a team server, the enabled identity providers and OAuth client-metadata addresses (SSRF),
  or following redirects;
- unbounded upstream requests, memory or output from one tool call;
- a stored keychain key sent to another instance, or read by `doctor`;
- `doctor --server` sending a credential to the wrong server;
- a planted configuration (a project that ships a client or `MB_CONFIG` file) that gets a stored keychain key sent to
  its author's host (T59 in the threat model).

**Writes** (experimental, off by default)

- a write while the switches are off, without a person's approval, sent twice, or different from what was approved;
- a model approving its own write, or an approval used by another caller;
- a write outside the caller's grant or shop list, past the daily limits, or without its audit record.

**Team server** (`mirakl-bridge serve` and the Worker)

- reading a stored Mirakl secret or the master key; using one person's or workspace's token, grant, cached answer,
  task or data for another;
- getting past a shop list or the customer-data, accounting and write switches; going over quotas;
- authentication or role bypass in the admin API, the panel, sign-in or sessions; CSRF or script injection in the
  panel;
- OAuth: code or refresh-token theft, open redirect, forged consent, a token accepted at another workspace;
- token guessing or replay beyond what the [threat model](docs/THREAT_MODEL.md) records; Host or Origin check bypass;
  instance URLs that make the server call an address it should not;
- a configuration file that, on import, grants more than its dry run shows;
- the anonymous public tool catalogue (when on) revealing more than tool definitions, or exhausting the server.

**Releases**

- anything that would let a published package, image or release file differ from the source it names.

Out of scope: Mirakl's services themselves (report those to Mirakl), and findings that need control of the user's
MCP client configuration or machine. The exception is the planted configuration above.

The threat model is in [docs/THREAT_MODEL.md](docs/THREAT_MODEL.md).
