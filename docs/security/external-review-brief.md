# Brief for the external security review

For an independent reviewer (task P9-02). It says what to review, how to run it, what is already known and what the
project expects back. The project's own audits, listed below, do not replace this review: they were made by the people
and tools that wrote the code.

**Status: no reviewer has been chosen.** Version 1.0.0 waits for this review.

## What the product is

`mirakl-bridge` is an MCP server that lets AI assistants read a Mirakl marketplace. It runs in three ways:

| Mode | Where | Holds secrets of |
|---|---|---|
| stdio | a person's machine, started by their MCP client | that person |
| `serve` | Node or Docker, SQLite, behind a TLS proxy | a team: Mirakl credentials sealed with a master key |
| Worker | Cloudflare Workers with D1 | the same as `serve` |

Reads are the default. Writes exist, are off unless several switches are on, are labelled experimental, and need a
person's approval for each attempt. About 51,000 lines of TypeScript; the web framework is Hono, the protocol layer the
MCP TypeScript SDK.

Read first: [ARCHITECTURE.md](../ARCHITECTURE.md) (request flow), [THREAT_MODEL.md](../THREAT_MODEL.md),
[SECURITY.md](../../SECURITY.md), then the hard rules in [AGENTS.md](../../AGENTS.md).

## Scope, in order of priority

| # | Area | Code | What must hold | Threats |
|---|---|---|---|---|
| 1 | OAuth 2.1 authorization server | `packages/auth/src/oauth`, `packages/http-app/src/oauth` | No token without the consent of the signed-in person; codes and refresh tokens used once; a client cannot be impersonated beyond what the consent page shows; the client-metadata fetch reaches public https hosts only | T38 to T48 |
| 2 | Isolation between people, workspaces and shops | `packages/auth/src/resolver.ts`, `packages/http-app/src/mcp.ts`, `tasks.ts`, `packages/core/src/grants.ts`, `query-cache.ts`, `tasks/` | One person's token, grant, cache or task never gives another's data; a shop list holds for every tool | T12 to T15, T17, T26, T65 to T69 |
| 3 | The write path | `packages/core/src/writes`, the approval page in `packages/http-app/src/panel` | No write without the approval of that exact request by that person; one attempt; nothing sent when the audit row cannot be written | T49 to T58 |
| 4 | Secrets at rest | `packages/auth/src/seal.ts`, `keyring.ts`, `rotate.ts`; the export and import of a configuration, `config-file.ts` (ADR-0031) | A database copy without the master key gives no Mirakl secret; a sealed secret cannot be moved to another row; rotation leaves no old seal | T21, T22, T24, T73, T74 |
| 5 | Sign-in, sessions and the panel | `packages/auth/src/identity`, `packages/http-app/src/panel`, `packages/admin-ui` | Only invited or allow-listed people get in; roles hold; CSRF, XSS and session fixation are not possible | T35 to T37 |
| 6 | Untrusted marketplace text | `packages/core/src/output` | Text from the marketplace cannot leave its `<untrusted-data>` block or forge one | T1 |
| 7 | Outbound requests | `packages/core/src/outbound.ts`, `mirakl/endpoints.ts`, `mirakl/operations.ts`, `telemetry/exporter.ts` | Requests go only to the allowed hosts (the instance, the Mirakl authentication server and, when turned on, one telemetry collector), with no redirect followed; no tool argument changes the host or the path; telemetry carries no marketplace data | T19, T63, T64 and the first table |
| 8 | The Worker | `apps/worker/src` | The same guarantees across isolates; the Free plan's limits fail closed | T27 to T34 |
| 9 | stdio, the keychain and the CLI | `apps/cli/src` | No secret in output, logs or snippets; no command built from untrusted values; a stored key goes only to the server it was stored for | T59 to T62 and the first table |
| 10 | The optional public catalogue, views and links | `packages/http-app/src/catalogue.ts`, `packages/core/src/views` | The anonymous endpoint lists tools and does nothing else; marketplace text runs nothing in a view; a link never leads outside the configured templates | T70 to T72, T75, T76 |

Out of scope: Mirakl's own services, Cloudflare and GitHub themselves, the identity providers, the MCP clients, and any
real marketplace. **Do not test against an instance or a server you do not own.** Everything below runs on loopback with
invented data.

## Setting up a target

Node 24 or newer and pnpm. No account and no real marketplace is needed.

```sh
git clone https://github.com/mhidalgo-lab/mirakl-bridge && cd mirakl-bridge
pnpm install
pnpm build
pnpm exec playwright install chromium
node e2e/stack.ts --serve --suite --info /tmp/mb-stack.json
```

The last command starts the built `serve` with a fake marketplace and a fake identity provider on loopback, runs the
browser suite to fill it, and keeps it running. The file gets the addresses and an owner session cookie.
`packages/http-app/test/isolation-harness.ts` and `oauth-harness.ts` build the same app in process, which is the fastest
way to turn an idea into a failing test. The Worker runs locally under workerd with
`pnpm exec vitest run --project worker`.

Please review a release tag and name it in the report.

## What was already done

- Automated on every pull request: CodeQL (`security-extended`), secret scan of the full history, dependency audit and
  review, hostile-text tests over every tool, authorization and isolation suites, a vulnerability scan of the image.
  Weekly: an OWASP ZAP baseline scan, signed out and as the owner.
- Internal reviews: [phase 4](phase-4-review.md), [phase 5](phase-5-review.md), and the later phases in their task files
  ([Phase 6](../tasks/phase-6/P6-20-phase-6-review-and-live-verification.md),
  [Phase 8](../tasks/phase-8/P8-12-phase-8-review.md)). They list what was found and fixed.
- Inventories: [cryptography](cryptography.md), [logging and audit](logging.md), [data protection](data-protection.md).

## Known and accepted

Each threat in the threat model ends with its *Residual* risk. The ones most likely to be reported again:

- The host operator of a team server can read everything the master key opens, and can edit the audit table.
- A bearer token works from any machine until it expires or is revoked.
- The private-address check resolves a name before `fetch` resolves it again (DNS rebinding window).
- A shared Mirakl credential shares its quota between the people who use it.
- Text inside the envelope can still try to persuade a model in words; the envelope marks it, it does not neutralise it.
- The writes were never run against a real Mirakl instance (P7-09).

A finding that shows one of these is worse than described is welcome.

## Questions we would most like answered

1. Can any sequence of authorize, consent, token, refresh and revoke requests, concurrent ones included, leave a live
   token that the person did not approve or believes revoked?
2. Can a person with a grant limited to some shops learn anything about another shop, through errors, counts, timing,
   caches, tasks or completions?
3. Can the preview a person approves differ from the request that is sent?
4. Can a byte sequence or a Unicode form in marketplace text close or imitate the envelope as a model would read it?
5. Is the key hierarchy sound: the wrapping, the associated data, the HKDF labels, the password-based export?

## What we expect back

A report with, for each finding: severity and how it was rated, the affected version and files, steps or a test that
reproduce it, and a suggested fix if there is one. Also what was looked at and found sound, and what was not covered.

Send findings through GitHub's private vulnerability reporting (Security tab), not in public issues. The project answers
within 7 days. A finding is closed by a fix with a regression test, or by an ADR that accepts it; the report, or a
summary the reviewer agrees with, is then published in this folder.
