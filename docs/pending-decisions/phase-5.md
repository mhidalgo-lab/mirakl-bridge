# Decisions (Phase 5)

Questions only the owner could answer, raised while starting Phase 5. All four were decided on 2026-12-17.

| # | Question | Decision | Where |
|---|---|---|---|
| 1 | Token format for MCP clients: opaque or signed JWT? | Opaque random tokens stored as SHA-256 hashes, like device tokens: access tokens for 1 hour, refresh tokens rotated on every use, 30 days idle and 90 days absolute. | ADR-0023 |
| 2 | Client registration: Client ID Metadata Documents (CIMD), Dynamic Client Registration (DCR), or an allowlist? | CIMD on, from any https host through a hardened fetch, with an optional host allowlist in the environment. DCR is built but off by default, behind an owner switch in the panel. | ADR-0023, P5-03 |
| 3 | What does consent let a person do? | Approve or deny only: the token carries exactly the person's grant (the grant stays the one place where access is narrowed). No remembered consent: every authorization shows the screen. | ADR-0023, P5-04 |
| 4 | Release and real clients | The maintainer releases (the "version packages" pull request stays open for them) and checks the real clients of P5-08; the automated rows of the matrix come from an OAuth end-to-end suite built on the MCP SDK client. | P5-08, P5-09 |
