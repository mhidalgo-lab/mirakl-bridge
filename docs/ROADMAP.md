# Roadmap

## Principles

1. **Read before write.** Every phase ships read-only value first. Writes come last, opt-in, with human approval.
2. **One core, many hosts.** Tools are written once in `packages/core` (web runtime) and hosted by stdio, a Node
   server and a Cloudflare Worker without change (ADR-0004).
3. **Say what was read.** A tool never claims more than the responses it received; unknowns are reported as unknown.
4. **Bounded by default.** Every call has a request budget, a time limit, a per-credential concurrency limit and an
   output cap (ADR-0009). Mirakl enforces call-frequency limits per API: we stay well under them.
5. **Unverified until verified.** Platform behaviour we have not observed on a real instance is tagged *to-verify*
   in RESEARCH.md and handled defensively in code.

## Phases at a glance

| Phase | Theme | What you can do afterwards | Release | Status |
|---|---|---|---|---|
| **0** | Foundations, spike | Docs, ADRs, research with public sources; API behaviour checked on a real instance | — | done (403, 429 and some import reports still open in P0-02) |
| **1** | Core + stdio | `npx mirakl-bridge`: 14 read-only tools (orders, shipments, diagnosis, shops, offers, catalog model, reference data, imports), prompts, resource, CLI (`doctor`, snippets, setup mode), Claude Code plugin, CI and release | v0.1 | **released 0.1.0** (2026-12-11) |
| **2** | Access model + self-hosted HTTP | `mirakl-bridge serve` on Node/Docker with SQLite: per-workspace URLs, per-device tokens, credentials encrypted at rest, operator grants narrowed to shops, pass-through keys, shared upstream rate limits, audit log, admin API and CLI | 0.3.0 (npm and `ghcr.io/mhidalgo-lab/mirakl-bridge`) | shipped in 0.3.0; P2-18 (live verification) open |
| **3** | Cloudflare Worker | The same server on Workers + D1 within Free-plan limits, reachable from every device | 0.4.0 (npm and `ghcr.io/mhidalgo-lab/mirakl-bridge`) | shipped in 0.4.0; P3-12 (live verification) and P3-14 open |
| **4** | Identity + admin panel | Google / GitHub / Cloudflare Access / OIDC sign-in; manage everything in the browser; members bring their own shop keys | 0.5.0 (npm and `ghcr.io/mhidalgo-lab/mirakl-bridge`) | shipped in 0.5.0; live checks with a real identity provider are open |
| **5** | OAuth 2.1 for MCP clients | claude.ai web, Claude mobile and IDEs connect with OAuth; per-device sessions | 0.6.0 (npm and `ghcr.io/mhidalgo-lab/mirakl-bridge`) | shipped in 0.6.0 (2026-12-17); real-client checks (P5-08) open |
| **6** | Tool breadth | Messages, incidents, returns, refunds, order documents, offer and sync imports, offer exports, shop details and name resolution; composite reports (shop health, orders at risk, import triage, what changed); prompts, resources, LLM evals | shipped in 0.2.0 (the next minor after 0.1.0) | shipped in 0.2.0; review fixes (P6-20) in the next patch, 0.6.1; live verification open |
| **7** | Opt-in writes | Accept/refuse lines, tracking, shipment confirmation, message replies, incidents, one offer's price or stock: previewed, approved by a person, audited, limited | 0.7.0 (npm and `ghcr.io/mhidalgo-lab/mirakl-bridge`) | shipped in 0.7.0 (2026-12-22) as experimental; verification on a writable instance (P7-09) blocked |
| **8** | Power features | Cache, back-office deep links, MCP Apps views, fuller `doctor`, config import/export, more clients, self-monitoring, keychain, quotas, MCP Tasks, public tool catalogue | 0.8.0 (npm and `ghcr.io/mhidalgo-lab/mirakl-bridge`) | shipped in 0.8.0 (2026-12-22); checks with real clients and a real back office (P8-02, P8-10) open |
| **9** | Hardening + launch | Threat-model final review, external review, performance, docs site, support policy | **v1.0** | in progress: threat model, performance, documentation site, support policy, ASVS mapping and its follow-ups done; 1.0.0 waits for the external review (P9-02) and every open real-instance and real-client check ([launch checklist](dev/launch-checklist.md)) |
| **10** | After 1.0 | Check an import file before it is imported, alerts without asking, and what demand calls for: snapshots, durable tasks, reviewed bulk changes, access from groups | after v1.0 | planned, not started ([tasks](#phase-10-after-10)) |

```mermaid
flowchart LR
  P0[0 Foundations] --> P1[1 Core + stdio]
  P1 --> P2[2 Access + HTTP]
  P2 --> P3[3 Worker]
  P3 --> P4[4 Identity + admin]
  P4 --> P5[5 OAuth]
  P1 --> P6[6 Tool breadth]
  P2 --> P7[7 Opt-in writes]
  P4 --> P7
  P5 --> P7
  P6 --> P8[8 Power features]
  P7 --> P8
  P8 --> P9[9 Hardening + 1.0]
  P9 --> P10[10 After 1.0]
```

**Order of work.** Phase 6 goes first (decision 2, pending-decisions/phase-2.md), then Phases 2–5.

**Parallelism.** Phase 6 depends only on Phase 1: new tools serve stdio users while the team platform (Phases 2–5) is
built, and its tasks are mostly independent once P6-01 has the operations. The write framework (P7-01, P7-02) needs
Phase 2; approval in the panel needs sessions (P4-02); the write scope needs OAuth (P5-09). Phase 8 items are
independent and picked by demand. Order and the move of OAuth out of the Worker phase: ADR-0016.

**Verification every phase.** Each phase ends with a review task and read-only checks against a real instance,
locally (ADR-0015). Writes need a writable test instance; until one exists they ship as experimental (decision 3).

## Task index

Task files: `docs/tasks/phase-N/`. Phases 0 and 1: [tasks/README.md](tasks/README.md).

### Phase 2: Access model + self-hosted HTTP

One server holds the marketplace credentials; each person gets a device token bound to one workspace. A workspace is one connection (instance + credential + role); a grant says who may use it, with which tool groups and, for operator connections, which shops.

| ID | Task | Priority | Depends on | Status |
|---|---|---|---|---|
| P2-01 | [Storage interface, schema and migrations](tasks/phase-2/P2-01-storage-interface-schema-and-migrations.md) | high | P1-06 | done |
| P2-02 | [SQLite adapter for Node](tasks/phase-2/P2-02-sqlite-adapter-for-node.md) | high | P2-01 | done |
| P2-03 | [Secrets encryption and master-key rotation](tasks/phase-2/P2-03-secrets-encryption-and-master-key-rotation.md) | high | P2-01 | done |
| P2-04 | [Access model and effective-permission resolver](tasks/phase-2/P2-04-access-model-and-effective-permission-resolver.md) | high | P2-01, P2-03 | done |
| P2-05 | [Device access tokens](tasks/phase-2/P2-05-device-access-tokens.md) | high | P2-04 | doing |
| P2-06 | [HTTP app (Hono) with per-workspace MCP endpoints](tasks/phase-2/P2-06-http-app-hono-with-per-workspace-mcp.md) | high | P2-05 | done |
| P2-07 | [Rate limiting and shared upstream limits](tasks/phase-2/P2-07-rate-limiting-and-shared-upstream-limits.md) | high | P2-06 | done |
| P2-08 | [Audit log](tasks/phase-2/P2-08-audit-log.md) | high | P2-06 | done |
| P2-09 | [Admin REST API](tasks/phase-2/P2-09-admin-rest-api.md) | high | P2-04, P2-05, P2-08 | done |
| P2-10 | [CLI management commands (local and remote)](tasks/phase-2/P2-10-cli-management-commands-local-and-remote.md) | medium | P2-09 | done |
| P2-11 | [Docker image](tasks/phase-2/P2-11-docker-image.md) | medium | P2-06 | done |
| P2-12 | [Authorization and isolation test suite](tasks/phase-2/P2-12-authorization-and-isolation-test-suite.md) | high | P2-06 | done |
| P2-13 | [Mirakl credential validation](tasks/phase-2/P2-13-mirakl-credential-validation.md) | medium | P2-03, P2-04 | done |
| P2-14 | [Pass-through workspaces](tasks/phase-2/P2-14-pass-through-workspaces.md) | low | P2-06, P2-08 | done |
| P2-15 | [Instance URL policy for servers](tasks/phase-2/P2-15-instance-url-policy-for-servers.md) | medium | P2-04 | done |
| P2-16 | [Security inventories](tasks/phase-2/P2-16-security-inventories.md) | medium | P2-03, P2-08 | done |
| P2-17 | [Self-hosting docs and threat model for serve](tasks/phase-2/P2-17-self-hosting-docs-and-threat-model-for.md) | medium | P2-10, P2-11 | done |
| P2-18 | [Phase 2 review and live verification](tasks/phase-2/P2-18-phase-2-review-and-live-verification.md) | high | all of the phase | todo |

### Phase 3: Cloudflare Worker

Same Hono app and core on Workers. No in-flight I/O shared between requests (L-201); limits that must hold deployment-wide live in storage (L-202).

| ID | Task | Priority | Depends on | Status |
|---|---|---|---|---|
| P3-01 | [Worker entry, bindings and boot single-flight](tasks/phase-3/P3-01-worker-entry-bindings-and-boot-single-flight.md) | high | P2-18 | done |
| P3-02 | [D1 adapter and shared migration runner](tasks/phase-3/P3-02-d1-adapter-and-shared-migration-runner.md) | high | P3-01 | done |
| P3-03 | [Workers limit presets and per-call budgets](tasks/phase-3/P3-03-workers-limit-presets-and-per-call-budgets.md) | high | P3-01 | done |
| P3-04 | [Rate limiting on Workers](tasks/phase-3/P3-04-rate-limiting-on-workers.md) | high | P3-02 | done |
| P3-05 | [Cloudflare setup script](tasks/phase-3/P3-05-cloudflare-setup-script.md) | medium | P3-01, P3-02 | done |
| P3-06 | [Worker test suite (workerd)](tasks/phase-3/P3-06-worker-test-suite-workerd.md) | high | P3-01 | done |
| P3-07 | [Cloudflare docs (deploy, limits, costs, custom domain)](tasks/phase-3/P3-07-cloudflare-docs-deploy-limits-costs-custom-domain.md) | medium | P3-05 | done |
| P3-08 | [Scheduled jobs: audit purge and key rotation on D1](tasks/phase-3/P3-08-scheduled-jobs-audit-purge-and-key-rotation.md) | medium | P3-02 | done |
| P3-09 | [CPU benchmark and cost check](tasks/phase-3/P3-09-cpu-benchmark-and-cost-check.md) | medium | P3-06 | done |
| P3-10 | [Self-hosted to Worker migration](tasks/phase-3/P3-10-self-hosted-to-worker-migration.md) | low | P3-02, P3-05 | done |
| P3-11 | [Optional exact limiter on a Durable Object](tasks/phase-3/P3-11-optional-exact-limiter-on-a-durable-object.md) | low | P3-04 | done |
| P3-12 | [Phase 3 review and staging verification](tasks/phase-3/P3-12-phase-3-review-and-staging-verification.md) | high | all of the phase | doing |
| P3-13 | [CPU per call on Workers](tasks/phase-3/P3-13-cpu-per-call-on-workers.md) | high | P3-09 | done |
| P3-14 | [Further CPU reduction per call](tasks/phase-3/P3-14-further-cpu-reduction.md) | medium | P3-13 | todo |

### Phase 4: Identity + admin panel

Sign-in comes before OAuth (Phase 5) because the consent screen needs a signed-in person.

| ID | Task | Priority | Depends on | Status |
|---|---|---|---|---|
| P4-01 | [Identity providers and owner bootstrap](tasks/phase-4/P4-01-identity-providers-and-owner-bootstrap.md) | high | P2-18 | done |
| P4-02 | [Admin sessions, roles, CSRF and re-authentication](tasks/phase-4/P4-02-admin-sessions-roles-csrf-and-re-authentication.md) | high | P4-01 | done |
| P4-03 | [Admin UI scaffold](tasks/phase-4/P4-03-admin-ui-scaffold.md) | high | P4-02 | done |
| P4-04 | [Admin screens](tasks/phase-4/P4-04-admin-screens.md) | high | P4-03 | done |
| P4-05 | [Audit viewer and usage statistics](tasks/phase-4/P4-05-audit-viewer-and-usage-statistics.md) | medium | P4-03 | done |
| P4-06 | [Connect page with client snippets](tasks/phase-4/P4-06-connect-page-with-client-snippets.md) | medium | P4-03 | done |
| P4-07 | [Member self-service: bring your own Mirakl key](tasks/phase-4/P4-07-member-self-service-bring-your-own-mirakl.md) | medium | P4-04, P2-13 | done |
| P4-08 | [Browser E2E and DAST baseline](tasks/phase-4/P4-08-browser-e2e-and-dast-baseline.md) | medium | P4-04 | done |
| P4-09 | [Admin security review](tasks/phase-4/P4-09-admin-security-review.md) | high | P4-04, P4-07 | done |
| P4-10 | [Admin documentation and Phase 4 review](tasks/phase-4/P4-10-admin-documentation-and-phase-4-review.md) | medium | P4-08, P4-09 | done |

### Phase 5: OAuth 2.1 for MCP clients

The server is the OAuth authorization server for MCP clients. It is unrelated to Mirakl's own OAuth (client credentials to the Mirakl authentication host), which stays a credential kind.

| ID | Task | Priority | Depends on | Status |
|---|---|---|---|---|
| P5-01 | [OAuth 2.1 authorization server](tasks/phase-5/P5-01-oauth-2-1-authorization-server.md) | high | P4-10 | done |
| P5-02 | [Protected resource metadata per workspace](tasks/phase-5/P5-02-protected-resource-metadata-per-workspace.md) | high | P5-01 | done |
| P5-03 | [Client registration: CIMD and DCR](tasks/phase-5/P5-03-client-registration-cimd-and-dcr.md) | high | P5-01 | done |
| P5-04 | [Consent screen and device handling](tasks/phase-5/P5-04-consent-screen-and-device-handling.md) | high | P5-01 | done |
| P5-05 | [Token lifecycle and refresh concurrency](tasks/phase-5/P5-05-token-lifecycle-and-refresh-concurrency.md) | high | P5-01 | done |
| P5-06 | [Abuse controls for unauthenticated endpoints](tasks/phase-5/P5-06-abuse-controls-for-unauthenticated-endpoints.md) | high | P5-03 | done |
| P5-07 | [Admin: connected apps and devices](tasks/phase-5/P5-07-admin-connected-apps-and-devices.md) | medium | P5-04 | done |
| P5-08 | [Real-client compatibility matrix](tasks/phase-5/P5-08-real-client-compatibility-matrix.md) | high | P5-05 | doing |
| P5-09 | [OAuth documentation and Phase 5 review](tasks/phase-5/P5-09-oauth-documentation-and-phase-5-review.md) | medium | P5-08 | doing |

### Phase 6: Tool breadth

Depends only on Phase 1, so it can run alongside Phases 2-5 and serve stdio users first. Every new API is checked on a real instance (ADR-0015) and recorded in RESEARCH.md before its tool is called done; until then it is to-verify and handled defensively. Keep the catalogue small: prefer extending a tool to adding one.

| ID | Task | Priority | Depends on | Status |
|---|---|---|---|---|
| P6-01 | [Research and operation catalogue for the Phase 6 APIs](tasks/phase-6/P6-01-research-and-operation-catalogue-for-the-phase.md) | high | P1-06 | done |
| P6-02 | [Messages: list_threads, get_thread](tasks/phase-6/P6-02-messages-list-threads-get-thread.md) | high | P6-01 | done |
| P6-03 | [Incidents, refunds and cancellations in orders](tasks/phase-6/P6-03-incidents-refunds-and-cancellations-in-orders.md) | high | P6-01 | done |
| P6-04 | [Returns](tasks/phase-6/P6-04-returns.md) | medium | P6-01 | done |
| P6-05 | [Order documents and custom fields](tasks/phase-6/P6-05-order-documents-and-custom-fields.md) | medium | P6-01 | done |
| P6-06 | [Offer imports and stock/price import status](tasks/phase-6/P6-06-offer-imports-and-stock-price-import-status.md) | high | P6-01 | done |
| P6-07 | [Offer exports for one shop or the marketplace](tasks/phase-6/P6-07-offer-exports-for-one-shop-or-the.md) | medium | P6-01 | done |
| P6-08 | [Accounting documents (read-only)](tasks/phase-6/P6-08-accounting-documents-read-only.md) | low | P6-01 | done |
| P6-09 | [Shop details: documents, evaluations, KPIs](tasks/phase-6/P6-09-shop-details-documents-evaluations-kpis.md) | medium | P6-01 | done |
| P6-10 | [Shop name resolution with per-credential cache](tasks/phase-6/P6-10-shop-name-resolution-with-per-credential-cache.md) | high | P6-09 | done |
| P6-11 | [Composite report: shop health](tasks/phase-6/P6-11-composite-report-shop-health.md) | high | P6-03, P6-06, P6-10 | done |
| P6-12 | [Composite report: orders at risk](tasks/phase-6/P6-12-composite-report-orders-at-risk.md) | high | P6-03 | done |
| P6-13 | [Composite report: import triage](tasks/phase-6/P6-13-composite-report-import-triage.md) | medium | P6-06 | done |
| P6-14 | [Composite report: what changed](tasks/phase-6/P6-14-composite-report-what-changed.md) | medium | P6-03, P6-06 | done |
| P6-15 | [MCP prompts (workflows)](tasks/phase-6/P6-15-mcp-prompts-workflows.md) | medium | P6-11, P6-12, P6-13 | done |
| P6-16 | [MCP resources](tasks/phase-6/P6-16-mcp-resources.md) | medium | P6-01 | done |
| P6-17 | [Cost accounting and composite grants](tasks/phase-6/P6-17-cost-accounting-and-composite-grants.md) | medium | P6-11 | done |
| P6-18 | [LLM tool evals and description tuning](tasks/phase-6/P6-18-llm-tool-evals-and-description-tuning.md) | high | P6-15 | done |
| P6-19 | [Consistency pass](tasks/phase-6/P6-19-consistency-pass.md) | high | P6-18 | done |
| P6-20 | [Phase 6 review and live verification](tasks/phase-6/P6-20-phase-6-review-and-live-verification.md) | high | P6-19 | doing |

### Phase 7: Opt-in writes

ADR-0024 supersedes ADR-0010 for the write kinds listed here. Refunds, cancellations, payments and file imports stay out unless a later ADR brings them in. Verification needs a writable test instance, and none is available.

| ID | Task | Priority | Depends on | Status |
|---|---|---|---|---|
| P7-01 | [ADR: opt-in writes](tasks/phase-7/P7-01-adr-opt-in-writes.md) | high | P2-18 | done |
| P7-02 | [Write framework](tasks/phase-7/P7-02-write-framework.md) | high | P7-01 | done |
| P7-03 | [Human approval: elicitation and out-of-band page](tasks/phase-7/P7-03-human-approval-elicitation-and-out-of-band.md) | high | P7-02, P4-02 | done |
| P7-04 | [Deployment-wide write limiter](tasks/phase-7/P7-04-deployment-wide-write-limiter.md) | high | P7-02 | done |
| P7-05 | [OAuth write scope](tasks/phase-7/P7-05-oauth-write-scope.md) | medium | P7-02, P5-09 | done |
| P7-06 | [Writes wave 1: order flow](tasks/phase-7/P7-06-writes-wave-1-order-flow.md) | high | P7-03, P7-04 | done |
| P7-07 | [Writes wave 2: messages and incidents](tasks/phase-7/P7-07-writes-wave-2-messages-and-incidents.md) | medium | P7-06 | done |
| P7-08 | [Writes wave 3: one offer's price or stock](tasks/phase-7/P7-08-writes-wave-3-one-offers-price-or.md) | medium | P7-06 | done |
| P7-09 | [Write verification on a writable instance](tasks/phase-7/P7-09-write-verification-on-a-writable-instance.md) | high | P7-06, P7-07, P7-08 | blocked |
| P7-10 | [Write docs, threat model and Phase 7 review](tasks/phase-7/P7-10-write-docs-threat-model-and-phase-7.md) | high | P7-09 | doing |

### Phase 8: Power features

Mostly independent of each other; pick by demand.

| ID | Task | Priority | Depends on | Status |
|---|---|---|---|---|
| P8-01 | [Query cache](tasks/phase-8/P8-01-query-cache.md) | medium | P2-18 | done |
| P8-02 | [Deep links to the Mirakl back office](tasks/phase-8/P8-02-deep-links-to-the-mirakl-back-office.md) | medium | P6-20 | doing |
| P8-03 | [MCP Apps views](tasks/phase-8/P8-03-mcp-apps-views.md) | low | P6-11 | done |
| P8-04 | [doctor: client configs and remote checks](tasks/phase-8/P8-04-doctor-client-configs-and-remote-checks.md) | medium | P1-06 | done |
| P8-05 | [Configuration import and export](tasks/phase-8/P8-05-configuration-import-and-export.md) | low | P2-18 | done |
| P8-06 | [Client integrations](tasks/phase-8/P8-06-client-integrations.md) | medium | P1-06 | done |
| P8-07 | [Self-monitoring with OpenTelemetry](tasks/phase-8/P8-07-self-monitoring-with-opentelemetry.md) | low | P2-18 | done |
| P8-08 | [OS keychain for local credentials](tasks/phase-8/P8-08-os-keychain-for-local-credentials.md) | medium | P1-06 | done |
| P8-09 | [Per-grant quotas and usage](tasks/phase-8/P8-09-per-grant-quotas-and-usage.md) | medium | P2-18 | done |
| P8-10 | [MCP Tasks for long-running work](tasks/phase-8/P8-10-mcp-tasks-for-long-running-work.md) | medium | P6-07 | doing |
| P8-11 | [Lazy auth and public tool catalogue](tasks/phase-8/P8-11-lazy-auth-and-public-tool-catalogue.md) | low | P2-18 | done |
| P8-12 | [Phase 8 review](tasks/phase-8/P8-12-phase-8-review.md) | high | all of the phase | done |

### Phase 9: Hardening + launch

| ID | Task | Priority | Depends on | Status |
|---|---|---|---|---|
| P9-01 | [Threat model final review, evidence map and fuzzing](tasks/phase-9/P9-01-threat-model-final-review-evidence-map-and.md) | high | P8-12 | done |
| P9-02 | [External security review](tasks/phase-9/P9-02-external-security-review.md) | high | P9-01 | doing |
| P9-03 | [Performance and cost review](tasks/phase-9/P9-03-performance-and-cost-review.md) | medium | P8-12 | done |
| P9-04 | [Documentation site](tasks/phase-9/P9-04-documentation-site.md) | medium | P8-12 | done |
| P9-05 | [Support, versioning and deprecation policy](tasks/phase-9/P9-05-support-versioning-and-deprecation-policy.md) | medium | P8-12 | done |
| P9-06 | [ASVS L2 mapping and OpenSSF Best Practices](tasks/phase-9/P9-06-asvs-l2-mapping-and-openssf-best-practices.md) | medium | P9-01 | done |
| P9-07 | [Release verification guide and signed releases](tasks/phase-9/P9-07-release-verification-guide-and-signed-releases.md) | medium | P9-05 | doing |
| P9-08 | [Launch checklist and 1.0.0](tasks/phase-9/P9-08-launch-checklist-and-1-0-0.md) | high | P9-02, P9-03, P9-04, P9-05, P9-06, P9-07 | doing |
| P9-09 | [Dependency updates release themselves](tasks/phase-9/P9-09-dependency-updates-release-themselves.md) | medium | P1-05 | done |
| P9-10 | [Transport security at the edge](tasks/phase-9/P9-10-transport-security.md) | medium | P9-06 | done |
| P9-11 | [Sign-in assurance and federated sessions](tasks/phase-9/P9-11-sign-in-assurance.md) | medium | P9-06 | done |
| P9-12 | [Session termination](tasks/phase-9/P9-12-session-termination.md) | low | P9-06 | done |
| P9-13 | [Security event logging](tasks/phase-9/P9-13-security-logging.md) | medium | P9-06 | done |
| P9-14 | [Written security rules](tasks/phase-9/P9-14-written-security-rules.md) | medium | P9-05, P9-06 | done |

### Phase 10: After 1.0

Planned from a review of the whole project (2026-12-31). Nothing here is promised or dated, and none of it is a condition
for 1.0.0. Order: first P10-01 and P10-02, which use the tools that exist; P10-03 may come before 1.0 because it helps to
close the open checks; the rest waits for real demand. Each needs an ADR before code, except P10-03 and P10-08.

| ID | Task | Priority | Depends on | Status |
|---|---|---|---|---|
| P10-01 | [Import preflight: check a file before it is imported](tasks/phase-10/P10-01-import-preflight.md) | high | P9-08 | todo |
| P10-02 | [Scheduled alerts and digests](tasks/phase-10/P10-02-alerts-and-digests.md) | high | P9-08 | todo |
| P10-03 | [A shareable compatibility report](tasks/phase-10/P10-03-compatibility-evidence.md) | medium | — | todo |
| P10-04 | [Report snapshots and comparison](tasks/phase-10/P10-04-report-snapshots.md) | medium | P9-08 | todo |
| P10-05 | [Tasks that survive a restart, and on Workers](tasks/phase-10/P10-05-durable-tasks.md) | low | P8-10 | todo |
| P10-06 | [Reviewed bulk changes](tasks/phase-10/P10-06-bulk-remediation.md) | low | P7-09 | blocked |
| P10-07 | [Access from identity-provider groups](tasks/phase-10/P10-07-group-provisioning.md) | low | P9-08 | todo |
| P10-08 | [Connect to the address that was checked](tasks/phase-10/P10-08-pinned-outbound-connections.md) | low | P9-02 | todo |

Non-goals for now: sending catalog or offer files (imports), refunds, cancellations, payment and accounting
operations (reading invoices and credit notes comes in P6-08 as an opt-in group), anything that runs an arbitrary API path (ADR-0007),
a platform that synchronises systems, and replacing the back office.

## Decision log

| Date | Decision | Where |
|---|---|---|
| 2026-12-11 | Names: `mirakl-bridge`, `MB_`, `io.github.mhidalgo-lab/mirakl-bridge` | ADR-0002 |
| 2026-12-11 | Operator and seller credentials, roles declared per tool | ADR-0006 |
| 2026-12-11 | Typed REST operation catalogue; no raw path tool | ADR-0007 |
| 2026-12-11 | Read-only v1; writes as an opt-in later phase | ADR-0010 |
| 2026-12-11 | Named connections; secrets only as environment references | ADR-0011 |
| 2026-12-11 | Team hosting: self-hosted Node/Docker first, Cloudflare Worker second | ADR-0012 |
| 2026-12-11 | Customer personal data opt-in per connection, off by default | ADR-0013 |
| 2026-12-11 | Private-terms check in CI through the `MB_DENYLIST` secret | ADR-0014 |
| 2026-12-11 | API facts verified locally on a client staging instance, no data published | ADR-0015 |
| 2026-12-11 | First release after the spike; npm name held by a placeholder | pending-decisions/phase-0.md |
| 2026-12-12 | Phases 2–9 re-cut: identity and OAuth after the Worker, tool breadth parallel to the team platform | ADR-0016 |
| 2026-12-14 | Phase 6 first; experimental writes if no writable instance; opt-in accounting group; per-tool shop scope; all three write waves | pending-decisions/phase-2.md |
| 2026-12-19 | Opt-in writes: approval in the client or on the panel, per-workspace policy; offer writes built with extra guards; writes ship experimental | ADR-0024, pending-decisions/phase-7.md |
| 2026-12-22 | Power features ship off by default: deep links from configured templates only, MCP Tasks experimental, a generic public catalogue on its own endpoint; keychain through the system's own tools | ADR-0026, ADR-0027, ADR-0030, ADR-0032, pending-decisions/phase-8.md |
| 2026-12-23 | Hardening: site on GitHub Pages; security fixes for the prior major for 6 months; 1.0.0 waits for the external review and every open real-instance and real-client check | pending-decisions/phase-9.md |
