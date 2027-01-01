# Architecture decision records

See ADR-0001 for when an ADR is needed.

| ADR | Title |
|---|---|
| [0001](0001-tasks-and-adrs.md) | Tasks and ADRs |
| [0002](0002-naming-and-disclaimer.md) | Naming and disclaimer |
| [0003](0003-license-and-dco.md) | License and DCO |
| [0004](0004-runtime-agnostic-core.md) | Runtime-agnostic core, Hono for HTTP hosts |
| [0005](0005-sdk-v2-stateless.md) | MCP SDK v2, stateless, both protocol eras |
| [0006](0006-operator-and-seller-roles.md) | Operator and seller credentials; roles per tool |
| [0007](0007-typed-operations-no-raw-paths.md) | Typed REST operations; no raw path tool |
| [0008](0008-output-contract.md) | Output contract and untrusted-data envelope |
| [0009](0009-budgets-retries-limits.md) | Budgets, retries and limits |
| [0010](0010-read-only-v1.md) | Read-only v1; writes as an opt-in later phase (superseded for its operations by 0024) |
| [0011](0011-named-connections.md) | Named connections; secrets as environment references |
| [0012](0012-team-hosting.md) | Team hosting: self-hosted Node/Docker first, Cloudflare Worker second |
| [0013](0013-customer-data-opt-in.md) | Customer personal data is opt-in per connection |
| [0014](0014-denylist-in-ci.md) | The private-terms check runs in CI when its secret exists |
| [0015](0015-verification-on-client-instances.md) | Verifying API facts on an instance we may read but must not publish from |
| [0016](0016-phase-order.md) | Phase order for the team platform and tool breadth |
| [0017](0017-phase-6-groups-and-accounting.md) | Tool groups for Phase 6; accounting data is opt-in per connection |
| [0018](0018-team-server-contracts.md) | Team server contracts (Phase 2) |
| [0019](0019-worker-contracts.md) | Cloudflare Worker contracts (Phase 3) |
| [0020](0020-worker-limits.md) | Worker limits: plan presets, edge throttle and the exact limiter (Phase 3) |
| [0021](0021-worker-operations.md) | Worker operations: setup script, first-owner link, scheduled rotation, migration from `serve` |
| [0022](0022-identity-and-admin-panel.md) | Identity providers, sessions, the admin panel and personal workspaces (Phase 4) |
| [0023](0023-oauth-for-mcp-clients.md) | OAuth 2.1 for MCP clients: authorization server, CIMD and DCR, consent, devices and tokens (Phase 5) |
| [0024](0024-opt-in-writes.md) | Opt-in writes, approved by a person (Phase 7) |
| [0025](0025-query-cache.md) | Query cache (Phase 8) |
| [0026](0026-back-office-deep-links.md) | Back-office links from configured templates (Phase 8) |
| [0027](0027-os-keychain.md) | Keys in the OS keychain for local use (Phase 8) |
| [0028](0028-grant-quotas.md) | Per-grant quotas and usage (Phase 8) |
| [0029](0029-self-monitoring-opentelemetry.md) | Self-monitoring with OpenTelemetry (Phase 8) |
| [0030](0030-mcp-tasks.md) | MCP Tasks for long-running work (Phase 8, experimental) |
| [0031](0031-configuration-files.md) | Configuration import and export (Phase 8) |
| [0032](0032-public-tool-catalogue.md) | A public tool catalogue on the team server (Phase 8) |
| [0033](0033-mcp-apps-views.md) | MCP Apps views (Phase 8) |
| [0034](0034-client-integrations-and-checks.md) | Client snippets, setup mode, and `doctor` checks of client files and team servers (Phase 8) |
| [0035](0035-public-contract-and-support.md) | Public contract and support after 1.0 |
| [0036](0036-carrier-domain-allow-list.md) | An optional allow-list of carrier domains for tracking addresses |
| [0037](0037-structured-content-row-cap.md) | `structuredContent` holds the same rows as the text (amends 0008) |
| [0038](0038-plain-http-behind-a-trusted-proxy.md) | `serve` refuses plain http that a trusted proxy reports |
| [0039](0039-sign-in-assurance-and-ending-every-session.md) | What counts as a recent sign-in, required claims, and ending every session (amends 0022) |
| [0040](0040-audit-log-copy-and-integrity.md) | A second copy of the audit log as log lines; no tamper evidence |
| [0041](0041-declared-output-schemas.md) | Output schemas are declared and tested, and not sent to clients (amends 0035) |
| [0042](0042-output-schemas-setting.md) | A setting that sends the output schemas to clients, off by default (amends 0041) |
