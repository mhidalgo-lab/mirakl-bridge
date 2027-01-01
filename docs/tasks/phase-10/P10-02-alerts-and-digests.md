---
id: P10-02
title: Scheduled alerts and digests
status: todo
priority: high
depends: [P9-08]
adr: []
---

## Scope

Tell a team when something needs attention without anyone asking: an order newly late, imports that keep failing, a shop
that got worse. Built on the existing reports, run on a schedule, sent once per event.

Smallest useful version: one daily or hourly digest per workspace, from `report_orders_at_risk` and
`report_import_triage`, to one webhook address set by an admin.

## Limits

- Off by default, per workspace, `serve` first. Workers have a limited number of cron triggers and smaller budgets.
- **No customer data and no marketplace text** in a notification: counts, codes, ids and a link to ask further.
- Runs within the credential's shared request limits and its own daily budget, behind interactive calls.
- Every run and every delivery in the audit log. Delivery failures are bounded and never block a tool call.
- State is limited to what avoids repeats: ids or digests with an expiry, listed in the data protection page.

## Open questions

- **Whose access runs it?** Today every read belongs to a person or device that can be revoked. Unattended reads need an
  owner, an expiry, and an answer for when that person leaves. Personal and pass-through workspaces have no credential
  to run with.
- **A new outbound path.** AGENTS.md hard rule 7 lists every one. An ADR must add this one: https only, allow-listed
  hosts, no redirects, signed bodies.
- Which channels after webhooks (email, chat), if any.

## Acceptance

- [ ] ADR: identity of unattended reads, outbound path, stored state; hard rule 7 updated
- [ ] Threat model: a stolen webhook address, a flood of events, alert text as an injection path
- [ ] An event is sent once across restarts and two processes
