# ADR-0016: Phase order for the team platform and tool breadth

- Status: accepted
- Date: 2026-12-12

## Context

ADR-0012 put OAuth 2.1 for MCP clients in the Worker phase, and the roadmap had more reads (Phase 4) after the team
servers and before an admin UI. OAuth consent needs a signed-in person, so it cannot come before identity; and more
reads help stdio users now without waiting for any server.

## Decision

Supersedes the phase mapping in ADR-0012 (its hosting decision stands):

- Phase 2: access model + self-hosted HTTP (`serve`, Docker, SQLite).
- Phase 3: Cloudflare Worker with D1, without OAuth.
- Phase 4: identity providers and the admin panel.
- Phase 5: OAuth 2.1 for MCP clients.
- Phase 6: tool breadth, which depends only on Phase 1 and runs in parallel with Phases 2–5.
- Phase 7: opt-in writes, under a new ADR that supersedes ADR-0010.
- Phase 8: power features. Phase 9: hardening and 1.0.

## Consequences

claude.ai web and mobile wait for Phase 5; Claude Code and desktop clients reach a team server from Phase 2 with
device tokens. Task files live in `docs/tasks/phase-2` to `phase-9`.
