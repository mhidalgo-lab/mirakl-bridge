---
id: P6-20
title: Phase 6 review and live verification
status: doing
priority: high
depends: [P6-19]
adr: [0015]
---

## Scope

Review, then read-only checks of every new tool against a real instance, locally.

## Acceptance

- [x] Correctness review and security audit of the Phase 6 surface on `main` (as Phases 2-5 left it); findings fixed
- [ ] Read-only live checks of every Phase 6 tool against a real instance (`pnpm test:live`, maintainer, local only)
- [ ] Review fixes released in 0.6.1 (the changesets release PR, maintainer). Phase 6 itself shipped in 0.2.0; 0.6.0 was the OAuth release

## Review findings (2026-12-18)

No critical or high findings. Fixed:

| Severity | Finding | Fix |
|---|---|---|
| medium | `structuredContent` carried upstream text with no envelope; the hostile tests scanned only the text | every string in structured content is cleaned like enveloped text and `_meta` marks it untrusted; hostile and composite tests scan it; ADR-0008 amendment, T1 residual |
| medium | `report_import_triage` sent `shop_id` for seller connections (hard rule 10) | refused before any request; a test checks every tool that takes `shop_id` |
| medium | one 429, 5xx or timeout in a composite discarded the parts already read | mapped to an `unavailable` coverage row; auth errors and aborts stay fatal |
| low | stdio did not keep one request of the budget back for the OAuth token exchange | shared `budgetCeiling()` for stdio and the team server |
| low | attachment and order document file names showed with customer data off | hidden unless customer data is on |
| low | a hand-made cursor skipped the 7-day window of `report_what_changed` and could raise the page size | window checked on every call; cursor page size clamped |
| low | paged composites re-read upstream per page | a note says rows may shift between pages |
| low | `report_what_changed` ignored `shop_ids` in its import parts | honoured |
| low | the `list_offers` operator delta said "Paged" but returned no cursor; the offers count of `report_what_changed` was "exact" on a cut export | real paging; `exact: false` when cut |
| low | date-times without a zone were read in host local time | read as UTC on every host |
| low | `shop_name` could not resolve granted shops beyond the first 200 | an allowlist of up to 100 shops is read by id |
| info | path values `.` and `..` were accepted | refused; upstream import ids checked |
| info | resources listed every tool; `prompts/get` and `completion/complete` were not audited | resources follow the caller's tools; both are audited |
| nit | `shop-review` promised contact details and planned operator tools for sellers; `whoami` gap advice named stdio settings on the team server | fixed |

Kept by decision: shop-scoped grants read catalogue import reports (hierarchies, attributes, value lists), which belong
to no shop; a shop name picked from completion can carry a short sentence into a user prompt (T1 residual).
