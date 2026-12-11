# Roadmap

## Principles

1. **Read before write.** Every phase ships read-only value first. Writes come last, opt-in, with human approval.
2. **One core, many hosts.** Tools are written once in `packages/core` (web runtime) and hosted by stdio, a Node
   server and a Cloudflare Worker without change (ADR-0004).
3. **Say what was read.** A tool never claims more than the responses it received; unknowns are reported as unknown.
4. **Bounded by default.** Every call has a request budget, a time limit, a per-credential concurrency limit and an
   output cap (ADR-0009). Mirakl enforces call-frequency limits per API: we stay well under them.
5. **Unverified until verified.** Platform behaviour we have not observed on a real instance is tagged *to-verify*
   in RESEARCH.md and handled defensively in code.

## Phases

| Phase | Content | Status |
|---|---|---|
| 0 | Foundation: docs, ADRs, research with public sources, spike checklist against a test instance | docs done; spike needs an instance |
| 1 | Core + stdio MVP on npm: 14 read-only tools (orders, shipments, diagnosis, shops, offers, catalog model, reference data, imports), prompts, resource, CLI (`doctor`, snippets, setup mode), Claude Code plugin, tests against a fake instance, router eval, CI, release pipeline (off) | built; release pending |
| 2 | **Team server, self-hosted**: `mirakl-bridge serve` on Node/Docker. Streamable HTTP (stateless), SQLite storage, per-person device tokens, credentials encrypted at rest, per-person connection grants (operator vs shop), pass-through mode (each person brings a key), audit log of tool calls | planned |
| 3 | **Team server, Cloudflare Worker**: the same app on Workers with D1, OAuth 2.1 for MCP clients, rate limits and budgets that fit the Free plan, no shared in-flight I/O between requests | planned |
| 4 | More reads: messages/threads, incidents and refunds detail, invoices and accounting documents, offer and product exports for one shop, catalog synchronisation status, order-level custom fields | planned |
| 5 | Admin UI and team management for `serve` and the Worker | planned |
| 6 | Opt-in writes behind an approval pipeline (preview, diff, human approval, audit): accept/refuse order lines, tracking updates, offer price/stock fixes | planned |
| 7 | Hardening and launch: client matrix, docs site, MCP Registry listing, 1.0 | planned |

Non-goals for now: sending catalog or offer files (imports), payment and accounting operations, anything that runs
an arbitrary API path (ADR-0007), and replacing the back office.

## Packages to come

Named here so the core is designed for them; not created until their phase: `packages/http-app` (Hono),
`packages/auth`, `packages/storage`, `packages/storage-sqlite`, `packages/storage-d1`, `packages/admin-ui`,
`apps/worker`, `docker/`, `site/`.

## Decision log

| Date | Decision | Where |
|---|---|---|
| 2026-12-11 | Names: `mirakl-bridge`, `MB_`, `io.github.mhidalgo-lab/mirakl-bridge` | ADR-0002 |
| 2026-12-11 | Operator and seller credentials, roles declared per tool | ADR-0006 |
| 2026-12-11 | Typed REST operation catalogue; no raw path tool | ADR-0007 |
| 2026-12-11 | Read-only v1; writes as an opt-in later phase | ADR-0010 |
| 2026-12-11 | Named connections; secrets only as environment references | ADR-0011 |
| 2026-12-11 | Team hosting: self-hosted Node/Docker first, Cloudflare Worker second | ADR-0012 |
| 2026-12-11 | Customer personal data opt-in per connection, off by default | ADR-0013 |
| 2026-12-11 | Private-terms check in CI through the `MB_DENYLIST` secret | ADR-0014 |
| 2026-12-11 | API facts verified locally on a client staging instance, no data published | ADR-0015 |
| 2026-12-11 | First release after the spike; npm name held by a placeholder | pending-decisions/phase-0.md |
