# Decisions (phases 2–9)

Questions only the owner could answer, raised while planning phases 2–9 (2026-12-12). All six were decided on
2026-12-14.

| # | Question | Decision | Where |
|---|---|---|---|
| 1 | Phase order: OAuth before or after sign-in? | Accept ADR-0016: Worker (3), sign-in and admin panel (4), OAuth (5). OAuth consent needs a signed-in person. | ADR-0016 |
| 2 | Start Phase 6 (tool breadth) before Phase 2? | Phase 6 first, starting with the P6-01 spike; then Phases 2–5. | ROADMAP.md |
| 3 | A writable test instance for Phase 7 | Look for one now. If none exists by Phase 7, writes ship as experimental: separate switch, off by default, "unverified" in descriptions and approvals; the label comes off once P7-09 passes. | P7-02, P7-09, P7-10 |
| 4 | Read accounting documents? | Yes, read-only, in a new `accounting` group off by default per connection, workspace and grant (like customer data). No downloads, no payments. | P6-08 |
| 5 | Operator grants limited to shops: tools that cannot filter by shop | Per tool: single-record tools check the shop of the response and fail closed; unfilterable list tools are hidden; reference tools stay. | P2-04 |
| 6 | Which write waves ship in Phase 7? | All three: order flow, messages and incidents, offer price/stock. Large price changes and zero quantities need their own confirmation. | P7-06, P7-07, P7-08 |
