# ADR-0017: Tool groups for Phase 6; accounting data is opt-in per connection

- Status: accepted
- Date: 2026-12-14

## Context

Phase 6 adds reads for message threads, composite reports, and accounting documents (invoices and credit notes).
Groups are part of the public contract (`MB_GROUPS`, the `groups` key, later workspace grants). Accounting documents
carry amounts charged to shops, their payment state and the shop's billing identity: like customer data (ADR-0013),
a team must decide deliberately to send them to an AI assistant (owner decision 4, `pending-decisions/phase-2.md`).

## Decision

- Three groups are added: `messages` (threads on orders and offers), `reports` (composite tools that read through
  the operations of other tools) and `accounting` (accounting documents, read only).
- `messages` and `reports` are default groups. `accounting` is **off by default**:
  - a connection turns it on with `MB_ACCOUNTING=true` in environment mode or `accounting: true` on a connection in
    `MB_CONFIG` (the environment variable is refused with `MB_CONFIG`, as for customer data);
  - without `MB_GROUPS`, the group is served when at least one connection turns it on; with `MB_GROUPS`, listing
    `accounting` without such a connection is a configuration error;
  - an accounting tool called on a connection that has not turned it on is refused before any request;
  - `whoami` reports `accounting: on|off` per connection.
- The team server (Phase 2) adds the same switch on workspaces and grants: on only when the connection, the
  workspace and the grant all allow it.
- Accounting stays read only: no document download (IV02), no payment or pay-out operation.
- Message bodies, participant names and attachment names are upstream text (ADR-0008). Customer-authored text in
  threads (names, ids, message bodies, topics) follows the customer-data switch (ADR-0013): hidden unless the
  connection shows customer data; only shop and operator messages always show. Attachment names and counts stay.

## Consequences

Default deployments do not expose accounting data. Composite reports can be granted or withheld as one group; which
groups a composite needs is tracked by P6-17.
