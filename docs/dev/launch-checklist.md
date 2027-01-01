# Launch checklist for 1.0.0

Everything that must be true before 1.0.0 (task P9-08). Decided on 2026-12-23
([phase 9 decisions](../pending-decisions/phase-9.md)): 1.0.0 waits for the external review **and** for every open
real-instance and real-client check. Mark a line done only with a link to the evidence.

## Needs people, accounts or an instance

| Done | Check | How | Task |
|---|---|---|---|
| no | External security review finished; findings fixed or accepted with an ADR | [brief](../security/external-review-brief.md) | P9-02 |
| no | Read-only checks of the team server on a real instance | `pnpm test:live`, then the same suite [through `serve`](testing.md#live-suite) | P2-18 |
| no | Read-only checks from a staging Worker on a real instance | [Cloudflare guide](../guide/cloudflare.md), then `pnpm test:live` with `MB_LIVE_SERVER` | P3-12 |
| no | Every Phase 6 tool on a real instance | `pnpm test:live`, once per role; a skipped step is not done | P6-20 |
| no | Every write on a **writable** instance; experimental label removed for those that pass | [ADR-0024](../adr/0024-opt-in-writes.md) | P7-09, P7-10 |
| no | Back-office link templates on a real operator and a real seller back office | [ADR-0026](../adr/0026-back-office-deep-links.md) | P8-02 |
| no | Sign-in with each real provider: Google, GitHub, an OpenID Connect provider, Cloudflare Access; then a sensitive panel action with each, which needs a recent sign-in (ADR-0039) | [admin panel guide](../guide/admin-panel.md) | P9-08 |
| no | OAuth with every client of the matrix: connects, refreshes, revokes | [how to check](../reference/compatibility.md#how-to-check-a-real-client) | P5-08 |
| no | Every configuration snippet in its real client | [compatibility](../reference/compatibility.md#configuration-formats) | P8-06 |
| no | The Claude Code plugin, with and without settings | branch `feat/p8-plugin` | P8-06 |
| no | MCP Tasks with a client that supports them | [ADR-0030](../adr/0030-mcp-tasks.md) | P8-10 |
| no | MCP Apps views in a client that shows them | [ADR-0033](../adr/0033-mcp-apps-views.md) | P9-08 |
| no | Public catalogue read by a registry; telemetry in a real collector with the example dashboard; shared cache on a Worker with a custom domain | ADRs 0032, 0029, 0025 | P9-08 |

A check that fails is an issue and a fix, not a footnote. A check that turns out to be impossible is a decision for the
owner: change this list through `docs/pending-decisions/phase-9.md`.

## Before the release

- [ ] The rest of Phase 9 is done, and no open task has a high or critical risk
- [ ] The contract snapshot is reviewed name by name: after 1.0 a rename is a breaking change (P9-05)
- [ ] Deprecated names that should not survive into 1.0 are removed
- [ ] README, SECURITY.md and the support policy describe 1.0, not the versions before it
- [ ] "Read-only" in `package.json`, `server.json`, both `plugin.json` files and the README still says what is true once
      the writes are no longer experimental
- [ ] The compatibility matrix is refreshed: versions and dates
- [ ] `docs/reference/performance.md` is measured again on the release candidate
- [ ] Contributions since the last release reviewed for private terms ([releasing](releasing.md))
- [ ] A major changeset, and a changelog entry that says what 1.0 promises

Not a condition for 1.0.0: P3-14 (less CPU per call on the Workers Free plan). The limit and the measurements are in the
Cloudflare guide.

## After the release

- [ ] Every channel verified with the commands of the release verification guide: npm, image, GitHub Release, MCP Registry
- [ ] The documentation site shows 1.0.0
- [ ] Directory listings: the MCP Registry entry (published by the release), then the public MCP directories the
      maintainer chooses
- [x] README badges: npm version, CI, OpenSSF Scorecard, OpenSSF Best Practices (each only once it exists)
- [ ] Announcement: what it does, that it is unofficial, read-only by default, what 1.0 promises, where to report a
      vulnerability
