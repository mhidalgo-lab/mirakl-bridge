# Decisions (phase 0)

Questions only the owner could answer. All six were decided on 2026-12-11.

| # | Question | Decision | Where |
|---|---|---|---|
| 1 | Test instance for the spike and the live suite | A client's staging instance may be used to verify API behaviour, locally only; none of its data enters the repository or CI. The CI live suite stays off until an instance usable in public exists. | ADR-0015, P0-02 |
| 2 | GitHub organisation and MCP Registry name | `mhidalgo-lab/mirakl-bridge`, `io.github.mhidalgo-lab/mirakl-bridge` | ADR-0002 |
| 3 | Operator API keys vs tokens | Keep accepting raw API keys (shop keys for sellers, existing operator keys), but document operator tokens and OAuth as the way to connect an operator: Mirakl has deprecated operator API keys and no longer lets operators create them. No `whoami` warning. Settled by the spike. | P0-02, RESEARCH.md |
| 4 | Customer personal data | Opt-in per connection, off by default (`MB_CUSTOMER_DATA`, `customerData`). | ADR-0013 |
| 5 | Release timing | First release (0.1.0) after the spike. A placeholder 0.0.1 holds the npm name now. | P1-06, docs/dev/releasing.md |
| 6 | Private-terms check in CI | CI passes the `MB_DENYLIST` secret to the check; the secret is created once outside contributions start. | ADR-0014 |
