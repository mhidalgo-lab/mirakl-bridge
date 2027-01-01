---
id: P10-06
title: Reviewed bulk changes
status: blocked
priority: low
depends: [P7-09]
adr: []
---

## Scope

Group several of the **existing** write operations into one plan that a person reviews item by item, then follow its
progress and outcome.

## Limits

- Blocked until single writes are verified on a writable instance (P7-09).
- No new kind of write: refunds, cancellations and payments stay out.
- Each item has its own preview, current-state check, approval, audit rows and place in the daily limit. Approving a plan
  never approves an item the person did not see.
- An item that changed since the preview is refused. Outcomes are done, failed or unknown; unknown is never retried.

## Open questions

- How a person reviews 50 items with attention: the panel, groups of equal changes, a hard cap.

## Acceptance

- [ ] ADR extending ADR-0024
- [ ] Threat model: approval fatigue, a plan altered after review
