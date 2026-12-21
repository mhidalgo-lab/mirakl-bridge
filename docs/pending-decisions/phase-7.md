# Decisions (Phase 7)

Questions only the owner could answer, raised while starting Phase 7. Decided on 2026-12-19.

| # | Question | Decision | Where |
|---|---|---|---|
| 1 | How does a person approve a write? | In the client through MCP elicitation where it can, and on the team server's panel page. Each workspace picks `panel` (default, out of band) or `client`; stdio writes only from clients that can show the confirmation. | ADR-0024, P7-03 |
| 2 | Mirakl's OF24 replaces every field of an offer and runs asynchronously: how is wave 3 (one offer's price or stock) built? | Built now, with extra guards: read the full offer, change only price, quantity or state, send every field back, refuse deletion, show the import id; experimental, with a warning that fields the read does not return may be reset. | ADR-0024, P7-08 |
| 3 | Is a writable test instance available for P7-09? | No: writes ship experimental (separate switch, "unverified" in descriptions and approvals) as decided in phase 2 decision 3. P7-09 and the v0.7 release stay open. | P7-02, P7-09 |
