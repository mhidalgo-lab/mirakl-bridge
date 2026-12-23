---
id: P8-12
title: Phase 8 review
status: done
priority: high
depends: [P8-01, P8-02, P8-04, P8-06, P8-08, P8-09, P8-10]
adr: []
---

## Scope

Review and bench of the Phase 8 hot paths.

## Acceptance

- [x] Release v0.8 (0.8.0, 2026-12-22)

## Result

**Review.** Every feature had a separate code review and security audit before its merge, and the merged phase had one
more, for how the features act together. That one found nothing above low severity: shop names read with a replaced key,
the audit name of an access change sent with quotas, a task whose credential was replaced as it ended, and documents
that still said nothing is stored. All four are fixed, the three in code with tests.

The feature reviews also found one bug older than the phase: a request body with byte-order marks in front passed the
batch refusal, the per-minute limits and the quotas of the team server. Fixed on its own (changeset `mcp-body-parsing`).

**Bench.** `pnpm bench:worker`, three alternating runs of the code before the phase and of the merged code with every
new setting off (before P8-03 and P8-05 were merged): the same upstream requests and storage calls for all 23 tools, and
no measurable change of CPU time (runs differ by up to about 20%, so a smaller change would not show). Not measured: the
cost with the new settings on, and a real Worker.

**Open, each in its own task or in the launch checklist (P9-08).**

- P8-02: link templates confirmed on a real operator and seller back office.
- P8-06: the Claude Code plugin change (branch `feat/p8-plugin`), ready to merge now that 0.8.0 has setup mode; to be tried once in Claude Code first.
- P8-10: MCP Tasks with a real client.
- Not tried in the real products: MCP Apps views, the client configuration formats, the public catalogue with a
  registry, the example dashboard with a collector, and the shared cache on a Worker with a custom domain.
