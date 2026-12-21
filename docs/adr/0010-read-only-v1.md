# ADR-0010: Read-only v1; writes as an opt-in later phase

- Status: accepted; superseded by ADR-0024 for the write operations it lists (Phase 7)
- Date: 2026-12-11

## Decision

v1 performs only GET requests. The registry refuses `write` and `destructive` tool kinds and the `writes` group.
Writes (order acceptance, tracking, offer fixes) come in a later phase behind an approval pipeline: preview, diff,
explicit human approval in the client or the team UI, and an audit log.

## Consequences

The server is safe to point at production with an operator credential. Users must act in the back office for now.
