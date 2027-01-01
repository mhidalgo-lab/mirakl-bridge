# Tasks

One file per deliverable, with YAML front matter (`id`, `title`, `status: todo|doing|done|blocked`, `depends`,
`adr`). See ADR-0001.

Phases 2–10 are summarised with priorities and dependencies in [ROADMAP.md](../ROADMAP.md#task-index).

| Task | Status |
|---|---|
| [P0-01: Foundation docs and ADRs](phase-0/P0-01-foundation-docs.md) | done |
| [P0-02: Spike: API behaviour on a test instance](phase-0/P0-02-spike-instance.md) | done |
| [P1-01: Core: connections, auth, operations, client, output contract](phase-1/P1-01-core.md) | done |
| [P1-02: v1 tools, prompts and resource](phase-1/P1-02-tools.md) | done |
| [P1-03: CLI: stdio, doctor, snippets, config](phase-1/P1-03-cli.md) | done |
| [P1-04: Claude Code plugin and Agent Plugins manifests](phase-1/P1-04-plugin.md) | done |
| [P1-05: CI, security and release pipeline](phase-1/P1-05-ci-release.md) | done |
| [P1-06: First release 0.1.0](phase-1/P1-06-first-release.md) | done |
| [P2-01: Storage interface, schema and migrations](phase-2/P2-01-storage-interface-schema-and-migrations.md) | done |
| [P2-02: SQLite adapter for Node](phase-2/P2-02-sqlite-adapter-for-node.md) | done |
| [P2-03: Secrets encryption and master-key rotation](phase-2/P2-03-secrets-encryption-and-master-key-rotation.md) | done |
| [P2-04: Access model and effective-permission resolver](phase-2/P2-04-access-model-and-effective-permission-resolver.md) | done |
| [P2-05: Device access tokens](phase-2/P2-05-device-access-tokens.md) | doing |
| [P2-06: HTTP app (Hono) with per-workspace MCP endpoints](phase-2/P2-06-http-app-hono-with-per-workspace-mcp.md) | done |
| [P2-07: Rate limiting and shared upstream limits](phase-2/P2-07-rate-limiting-and-shared-upstream-limits.md) | done |
| [P2-08: Audit log](phase-2/P2-08-audit-log.md) | done |
| [P2-09: Admin REST API](phase-2/P2-09-admin-rest-api.md) | done |
| [P2-10: CLI management commands (local and remote)](phase-2/P2-10-cli-management-commands-local-and-remote.md) | done |
| [P2-11: Docker image](phase-2/P2-11-docker-image.md) | done |
| [P2-12: Authorization and isolation test suite](phase-2/P2-12-authorization-and-isolation-test-suite.md) | done |
| [P2-13: Mirakl credential validation](phase-2/P2-13-mirakl-credential-validation.md) | done |
| [P2-14: Pass-through workspaces](phase-2/P2-14-pass-through-workspaces.md) | done |
| [P2-15: Instance URL policy for servers](phase-2/P2-15-instance-url-policy-for-servers.md) | done |
| [P2-16: Security inventories](phase-2/P2-16-security-inventories.md) | done |
| [P2-17: Self-hosting docs and threat model for serve](phase-2/P2-17-self-hosting-docs-and-threat-model-for.md) | done |
| [P2-18: Phase 2 review and live verification](phase-2/P2-18-phase-2-review-and-live-verification.md) | todo |
| [P3-01: Worker entry, bindings and boot single-flight](phase-3/P3-01-worker-entry-bindings-and-boot-single-flight.md) | done |
| [P3-02: D1 adapter and shared migration runner](phase-3/P3-02-d1-adapter-and-shared-migration-runner.md) | done |
| [P3-03: Workers limit presets and per-call budgets](phase-3/P3-03-workers-limit-presets-and-per-call-budgets.md) | done |
| [P3-04: Rate limiting on Workers](phase-3/P3-04-rate-limiting-on-workers.md) | done |
| [P3-05: Cloudflare setup script](phase-3/P3-05-cloudflare-setup-script.md) | done |
| [P3-06: Worker test suite (workerd)](phase-3/P3-06-worker-test-suite-workerd.md) | done |
| [P3-07: Cloudflare docs (deploy, limits, costs, custom domain)](phase-3/P3-07-cloudflare-docs-deploy-limits-costs-custom-domain.md) | done |
| [P3-08: Scheduled jobs: audit purge and key rotation on D1](phase-3/P3-08-scheduled-jobs-audit-purge-and-key-rotation.md) | done |
| [P3-09: CPU benchmark and cost check](phase-3/P3-09-cpu-benchmark-and-cost-check.md) | done |
| [P3-10: Self-hosted to Worker migration](phase-3/P3-10-self-hosted-to-worker-migration.md) | done |
| [P3-11: Optional exact limiter on a Durable Object](phase-3/P3-11-optional-exact-limiter-on-a-durable-object.md) | done |
| [P3-12: Phase 3 review and staging verification](phase-3/P3-12-phase-3-review-and-staging-verification.md) | doing |
| [P3-13: CPU per call on Workers](phase-3/P3-13-cpu-per-call-on-workers.md) | done |
| [P3-14: Further CPU reduction per call](phase-3/P3-14-further-cpu-reduction.md) | todo |
| [P4-01: Identity providers and owner bootstrap](phase-4/P4-01-identity-providers-and-owner-bootstrap.md) | done |
| [P4-02: Admin sessions, roles, CSRF and re-authentication](phase-4/P4-02-admin-sessions-roles-csrf-and-re-authentication.md) | done |
| [P4-03: Admin UI scaffold](phase-4/P4-03-admin-ui-scaffold.md) | done |
| [P4-04: Admin screens](phase-4/P4-04-admin-screens.md) | done |
| [P4-05: Audit viewer and usage statistics](phase-4/P4-05-audit-viewer-and-usage-statistics.md) | done |
| [P4-06: Connect page with client snippets](phase-4/P4-06-connect-page-with-client-snippets.md) | done |
| [P4-07: Member self-service: bring your own Mirakl key](phase-4/P4-07-member-self-service-bring-your-own-mirakl.md) | done |
| [P4-08: Browser E2E and DAST baseline](phase-4/P4-08-browser-e2e-and-dast-baseline.md) | done |
| [P4-09: Admin security review](phase-4/P4-09-admin-security-review.md) | done |
| [P4-10: Admin documentation and Phase 4 review](phase-4/P4-10-admin-documentation-and-phase-4-review.md) | done |
| [P5-01: OAuth 2.1 authorization server](phase-5/P5-01-oauth-2-1-authorization-server.md) | done |
| [P5-02: Protected resource metadata per workspace](phase-5/P5-02-protected-resource-metadata-per-workspace.md) | done |
| [P5-03: Client registration: CIMD and DCR](phase-5/P5-03-client-registration-cimd-and-dcr.md) | done |
| [P5-04: Consent screen and device handling](phase-5/P5-04-consent-screen-and-device-handling.md) | done |
| [P5-05: Token lifecycle and refresh concurrency](phase-5/P5-05-token-lifecycle-and-refresh-concurrency.md) | done |
| [P5-06: Abuse controls for unauthenticated endpoints](phase-5/P5-06-abuse-controls-for-unauthenticated-endpoints.md) | done |
| [P5-07: Admin: connected apps and devices](phase-5/P5-07-admin-connected-apps-and-devices.md) | done |
| [P5-08: Real-client compatibility matrix](phase-5/P5-08-real-client-compatibility-matrix.md) | doing |
| [P5-09: OAuth documentation and Phase 5 review](phase-5/P5-09-oauth-documentation-and-phase-5-review.md) | doing |
| [P6-01: Research and operation catalogue for the Phase 6 APIs](phase-6/P6-01-research-and-operation-catalogue-for-the-phase.md) | done |
| [P6-02: Messages: list_threads, get_thread](phase-6/P6-02-messages-list-threads-get-thread.md) | done |
| [P6-03: Incidents, refunds and cancellations in orders](phase-6/P6-03-incidents-refunds-and-cancellations-in-orders.md) | done |
| [P6-04: Returns](phase-6/P6-04-returns.md) | done |
| [P6-05: Order documents and custom fields](phase-6/P6-05-order-documents-and-custom-fields.md) | done |
| [P6-06: Offer imports and stock/price import status](phase-6/P6-06-offer-imports-and-stock-price-import-status.md) | done |
| [P6-07: Offer exports for one shop or the marketplace](phase-6/P6-07-offer-exports-for-one-shop-or-the.md) | done |
| [P6-08: Accounting documents (read-only)](phase-6/P6-08-accounting-documents-read-only.md) | done |
| [P6-09: Shop details: documents, evaluations, KPIs](phase-6/P6-09-shop-details-documents-evaluations-kpis.md) | done |
| [P6-10: Shop name resolution with per-credential cache](phase-6/P6-10-shop-name-resolution-with-per-credential-cache.md) | done |
| [P6-11: Composite report: shop health](phase-6/P6-11-composite-report-shop-health.md) | done |
| [P6-12: Composite report: orders at risk](phase-6/P6-12-composite-report-orders-at-risk.md) | done |
| [P6-13: Composite report: import triage](phase-6/P6-13-composite-report-import-triage.md) | done |
| [P6-14: Composite report: what changed](phase-6/P6-14-composite-report-what-changed.md) | done |
| [P6-15: MCP prompts (workflows)](phase-6/P6-15-mcp-prompts-workflows.md) | done |
| [P6-16: MCP resources](phase-6/P6-16-mcp-resources.md) | done |
| [P6-17: Cost accounting and composite grants](phase-6/P6-17-cost-accounting-and-composite-grants.md) | done |
| [P6-18: LLM tool evals and description tuning](phase-6/P6-18-llm-tool-evals-and-description-tuning.md) | done |
| [P6-19: Consistency pass](phase-6/P6-19-consistency-pass.md) | done |
| [P6-20: Phase 6 review and live verification](phase-6/P6-20-phase-6-review-and-live-verification.md) | doing |
| [P7-01: ADR: opt-in writes](phase-7/P7-01-adr-opt-in-writes.md) | done |
| [P7-02: Write framework](phase-7/P7-02-write-framework.md) | done |
| [P7-03: Human approval: elicitation and out-of-band page](phase-7/P7-03-human-approval-elicitation-and-out-of-band.md) | done |
| [P7-04: Deployment-wide write limiter](phase-7/P7-04-deployment-wide-write-limiter.md) | done |
| [P7-05: OAuth write scope](phase-7/P7-05-oauth-write-scope.md) | done |
| [P7-06: Writes wave 1: order flow](phase-7/P7-06-writes-wave-1-order-flow.md) | done |
| [P7-07: Writes wave 2: messages and incidents](phase-7/P7-07-writes-wave-2-messages-and-incidents.md) | done |
| [P7-08: Writes wave 3: one offer's price or stock](phase-7/P7-08-writes-wave-3-one-offers-price-or.md) | done |
| [P7-09: Write verification on a writable instance](phase-7/P7-09-write-verification-on-a-writable-instance.md) | blocked |
| [P7-10: Write docs, threat model and Phase 7 review](phase-7/P7-10-write-docs-threat-model-and-phase-7.md) | doing |
| [P8-01: Query cache](phase-8/P8-01-query-cache.md) | done |
| [P8-02: Deep links to the Mirakl back office](phase-8/P8-02-deep-links-to-the-mirakl-back-office.md) | doing |
| [P8-03: MCP Apps views](phase-8/P8-03-mcp-apps-views.md) | done |
| [P8-04: doctor: client configs and remote checks](phase-8/P8-04-doctor-client-configs-and-remote-checks.md) | done |
| [P8-05: Configuration import and export](phase-8/P8-05-configuration-import-and-export.md) | done |
| [P8-06: Client integrations](phase-8/P8-06-client-integrations.md) | done |
| [P8-07: Self-monitoring with OpenTelemetry](phase-8/P8-07-self-monitoring-with-opentelemetry.md) | done |
| [P8-08: OS keychain for local credentials](phase-8/P8-08-os-keychain-for-local-credentials.md) | done |
| [P8-09: Per-grant quotas and usage](phase-8/P8-09-per-grant-quotas-and-usage.md) | done |
| [P8-10: MCP Tasks for long-running work](phase-8/P8-10-mcp-tasks-for-long-running-work.md) | doing |
| [P8-11: Lazy auth and public tool catalogue](phase-8/P8-11-lazy-auth-and-public-tool-catalogue.md) | done |
| [P8-12: Phase 8 review](phase-8/P8-12-phase-8-review.md) | done |
| [P9-01: Threat model final review, evidence map and fuzzing](phase-9/P9-01-threat-model-final-review-evidence-map-and.md) | done |
| [P9-02: External security review](phase-9/P9-02-external-security-review.md) | doing |
| [P9-03: Performance and cost review](phase-9/P9-03-performance-and-cost-review.md) | done |
| [P9-04: Documentation site](phase-9/P9-04-documentation-site.md) | done |
| [P9-05: Support, versioning and deprecation policy](phase-9/P9-05-support-versioning-and-deprecation-policy.md) | done |
| [P9-06: ASVS L2 mapping and OpenSSF Best Practices](phase-9/P9-06-asvs-l2-mapping-and-openssf-best-practices.md) | done |
| [P9-07: Release verification guide and signed releases](phase-9/P9-07-release-verification-guide-and-signed-releases.md) | doing |
| [P9-08: Launch checklist and 1.0.0](phase-9/P9-08-launch-checklist-and-1-0-0.md) | doing |
| [P9-09: Dependency updates release themselves](phase-9/P9-09-dependency-updates-release-themselves.md) | done |
| [P9-10: Transport security at the edge](phase-9/P9-10-transport-security.md) | done |
| [P9-11: Sign-in assurance and federated sessions](phase-9/P9-11-sign-in-assurance.md) | done |
| [P9-12: Session termination](phase-9/P9-12-session-termination.md) | done |
| [P9-13: Security event logging](phase-9/P9-13-security-logging.md) | done |
| [P9-14: Written security rules](phase-9/P9-14-written-security-rules.md) | done |
| [P10-01: Import preflight: check a file before it is imported](phase-10/P10-01-import-preflight.md) | todo |
| [P10-02: Scheduled alerts and digests](phase-10/P10-02-alerts-and-digests.md) | todo |
| [P10-03: A shareable compatibility report](phase-10/P10-03-compatibility-evidence.md) | todo |
| [P10-04: Report snapshots and comparison](phase-10/P10-04-report-snapshots.md) | todo |
| [P10-05: Tasks that survive a restart, and on Workers](phase-10/P10-05-durable-tasks.md) | todo |
| [P10-06: Reviewed bulk changes](phase-10/P10-06-bulk-remediation.md) | blocked |
| [P10-07: Access from identity-provider groups](phase-10/P10-07-group-provisioning.md) | todo |
| [P10-08: Connect to the address that was checked](phase-10/P10-08-pinned-outbound-connections.md) | todo |
