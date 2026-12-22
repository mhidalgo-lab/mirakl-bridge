# Decisions (Phase 8)

Questions only the owner could answer, raised while starting Phase 8. Decided on 2026-12-22.

| # | Question | Decision | Where |
|---|---|---|---|
| 1 | Mirakl does not document its back-office paths, and none is verified: do deep links ship? | Yes, off by default, with configurable templates and unverified ones labelled. The task stays open until a real instance confirms them. | ADR-0026, P8-02 |
| 2 | How does the CLI reach the OS keychain? | Through the tools the system has, with no native dependency. | ADR-0027, P8-08 |
| 3 | The MCP Tasks extension is experimental: does it ship? | Yes, off by default and marked experimental. | ADR-0030, P8-10 |
| 4 | What may a client see without signing in? | A generic tool catalogue only, on a separate endpoint, behind a setting that is off by default; every call is refused. | ADR-0032, P8-11 |

## Defaults chosen while building

Not asked, reported to the owner. Each can be changed.

| Choice | Where |
|---|---|
| The query cache is off by default, with one switch (`MB_CACHE`). | ADR-0025 |
| Admins, not only owners, may change quotas. | ADR-0028 |
| Telemetry goes to `https` collectors, or `http` on loopback only. On the Workers Free plan it sends traces and metrics but no logs, and takes the spare subrequests before the shared cache. | ADR-0029 |
| The limits of MCP Tasks are constants, and every call of a tool that supports tasks becomes one when the client declares the extension. | ADR-0030 |
| Configuration files are imported and exported on the local database only, with passphrases of at least 15 characters. Giving more access needs its own flag. | ADR-0031 |
| The public catalogue does not tell the release version. | ADR-0032 |
| On a team server, clients of the 2025 protocol get no MCP Apps views. | ADR-0033 |
| A local server with an address but no credential starts in setup mode. | ADR-0034 |
