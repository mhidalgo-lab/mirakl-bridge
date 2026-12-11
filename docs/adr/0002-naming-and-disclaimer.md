# ADR-0002: Naming and disclaimer

- Status: accepted
- Date: 2026-12-11

## Context

The project connects to a commercial platform it is not affiliated with. Names must be descriptive without implying
endorsement, and stable once published.

## Decision

- Package and command: `mirakl-bridge`. MCP server key in client snippets: `mirakl`. MCP Registry name:
  `io.github.mhidalgo-lab/mirakl-bridge`.
- Environment prefix `MB_`; error codes `MB_*`; result metadata keys `mirakl-bridge/result` and
  `mirakl-bridge/error`; resource scheme `mirakl-bridge://`.
- Every user-facing entry point (README, NOTICE, CLI help, `whoami` notes, server description) states that the
  project is unofficial and not affiliated with Mirakl.

## Consequences

Renaming later is a breaking change for every configuration; these names are fixed for 1.x.
