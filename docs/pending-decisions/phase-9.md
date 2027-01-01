# Decisions (Phase 9)

Questions only the owner could answer, raised while starting Phase 9. Decided on 2026-12-23.

| # | Question | Decision | Where |
|---|---|---|---|
| 1 | Where is the documentation site published? | GitHub Pages, from `main` through Actions. | P9-04 |
| 2 | How long does an older version get security fixes after 1.0? | The latest minor gets every fix; the previous major gets security fixes for 6 months after a new major. Deprecated names keep working for at least one minor release and 3 months. | P9-05 |
| 3 | Writes, MCP Tasks, MCP Apps views and back-office links are not verified in real products: does 1.0 ship without that? | No. 1.0.0 waits for every open real-instance and real-client check. | P9-08 |
| 4 | Who does the external security review? | Not chosen yet. A brief for the reviewer is prepared now; the task stays open and 1.0.0 waits for it. The project's own audits do not count as external. | P9-02, P9-08 |

Raised by the reviews of the phase, decided the same day:

| # | Question | Decision | Where |
|---|---|---|---|
| 5 | The stable VitePress needs a Vite version with security advisories: may the site pin a pre-release? | Yes, an exact version. It only builds the site. | P9-04 |
| 6 | Private vulnerability reporting was off, although SECURITY.md names it. | Turned on. | SECURITY.md |
| 7 | `main` has no protection. | A ruleset: no force push or deletion, a pull request with 0 approvals, the CI and Security checks. Admins may bypass on a pull request. Active since 2026-12-23. Changed 2026-12-24: the macOS job is not required and does not run on pull requests, because its runners are scarce; it runs on `main`, weekly and by hand. | P9-06 |
| 8 | May a security fix, or an API that Mirakl removes, break the contract before a new major version? | Yes, as narrow as possible, with an ADR and a clear changelog entry. | ADR-0035 |
| 9 | Are the minimum Node.js version and the telemetry names part of the contract? | No. | ADR-0035 |
| 10 | Should the domains of a tracking link (`carrier_url`) be limited? | An optional allow-list. Without it, a person's approval decides, as before. | ADR-0036 |
| 11 | `structuredContent` could hold more rows than the text. | The same cap for both. | ADR-0037 |

Raised by the ASVS follow-ups, decided 2026-12-24:

| # | Question | Decision | Where |
|---|---|---|---|
| 12 | How long may a fix for a vulnerable dependency or base image take, from when it is available? | Critical 7 days, high 30, medium 90, low with the next regular update. | P9-14 |
| 13 | What does re-authentication require of each sign-in provider? | Cloudflare Access must show a recently issued login; GitHub, and Google without a sign-in time, stay as they are and are documented as weaker; an opt-in setting refuses providers that cannot prove it. | P9-11, ADR-0039 |
| 14 | What does `serve` do with a request that arrived over plain http? | It refuses by default a request that a trusted proxy marks as plain http when the public URL is https. | P9-10, ADR-0038 |
| 15 | Which tool builds the documentation site? | Astro Starlight replaces VitePress; its page policy allows WebAssembly for the search. This replaces decision 5. | P9-04 |

## Open

Raised 2027-01-01 by a review of the whole project:

| # | Question | Recommendation | Where |
|---|---|---|---|
| 16 | May `tools/list` carry the output schemas? It would grow from under 40,000 to about 68,000 bytes, which many clients put in the model's context in every session. | No, until a client that uses them asks for it. The fields are in `docs/reference/contract.txt`. | ADR-0041 |
