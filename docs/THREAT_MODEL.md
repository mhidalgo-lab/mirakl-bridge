# Threat model

Scope: the stdio server (phase 1). The team server and the Worker add their own section when built.

**Assets:** the configured credentials (shop API keys, operator tokens, OAuth client secrets and the access tokens
they yield); marketplace data, including customer personal data in orders; the user's MCP session (an assistant
acting on instructions); the user's machine and network; the instance's API quota.

**Trust boundaries:** MCP client ↔ server (tool arguments come from a model and may be attacker-influenced);
server ↔ Mirakl (responses carry text written by sellers, customers, operators and integrations).

| Id | Threat | Mitigations | Tests |
|---|---|---|---|
| T1 | **Prompt injection through marketplace text.** A product title, shop name, reason label, message or import report tells the assistant to do something. | Every upstream string is rendered inside `<untrusted-data id="…">` with a random id per result; look-alike markers are neutralised; summaries and notes never contain upstream text (only codes that match a strict pattern); upstream error messages are sanitised; server instructions and the conduct skill say envelope content is data. | `hostile.test.ts` (every tool), `output.test.ts` |
| T2 | **Credential leakage.** A key, token or client secret appears in logs, tool output, errors, snippets or crash output. | `Secret` wrapper (`hint()` shows the last 4); redaction in the logger; YAML secrets only as `${ENV}` references; tool arguments refuse secret-like names; snippets use placeholders; OAuth errors never include the form body. | `config.test.ts`, `stdio.e2e.test.ts` (stderr), `client.test.ts` (OAuth), `snippets.test.ts`, `whoami` test |
| T3 | **SSRF / request redirection.** Configuration or arguments make the server call another host. | The instance URL is configuration only (https, no credentials, no query); OAuth token URL must be a `*.mirakl.net` https URL; no tool argument is a URL or path; path values are validated; redirects are not followed; `MB_TEST_ENDPOINT` must be loopback. | `config.test.ts`, `client.test.ts` |
| T4 | **Cost and quota blow-up.** A model loops over calls, or one call fans out. | Per-call budget (`MB_CALL_BUDGET`) and declared costs; tools above the budget are hidden; retries only on 429/5xx with a cap and full jitter; per-credential concurrency limit (default 3); page and output caps. | `tools.test.ts` (cost), `client.test.ts` (retries) |
| T5 | **Oversized or malformed responses.** Memory exhaustion or parser confusion. | Byte cap before parsing; error reports cut to 50 lines; binary reports not shown; defensive normalisation. | `client.test.ts`, `output.test.ts`, `tools.test.ts` |
| T6 | **Request injection.** Argument text changes the request (extra parameters, another path, list splitting). | Typed operations with declared parameters; values validated (ids without commas or control characters, ISO dates, integer path values); `URLSearchParams` encoding. | `client.test.ts` |
| T7 | **Cross-connection or cross-role confusion.** An answer from one shop or instance is reported as another's, or a seller credential is used for operator questions. | Every result names its connection and role; tools declare roles; operator-only arguments refused for sellers; cursors bound to tool, connection and filters; caches keyed by credential. | `paging.test.ts`, `tools.test.ts`, `catalogue.test.ts` |
| T8 | **Personal data over-exposure.** Customer names, addresses, phone numbers and emails flow into the conversation without need. | Hidden by default; shown only for connections whose configuration turns it on (ADR-0013), only in `get_order` and `search_orders`, only inside envelope blocks; `whoami` says whether it is shown; the conduct skill asks to quote only what is needed. | `tools.test.ts` (hidden by default, shown when on), `hostile.test.ts`, `config.test.ts` |
| T11 | **Client data reaching the repository during verification.** Output from a client instance is pasted into docs, fixtures, issues or CI. | The spike reports shape facts only and writes to a gitignored folder; client instances are never configured in CI; the instance host and client names are in the private denylist (ADR-0015). | `pnpm lint` (denylist), review |
| T9 | **Supply chain.** A compromised dependency or action. | Exact pins, pnpm `minimumReleaseAge` and trust policy, SHA-pinned actions, CodeQL, gitleaks, audit, provenance on publish. | CI |
| T10 | **Writes by accident.** A tool changes the marketplace. | The operation catalogue refuses anything but GET; the registry refuses write kinds and the `writes` group; the live suite uses a fetch that only allows GET to the configured instance. | `client.test.ts`, `catalogue.test.ts` |
