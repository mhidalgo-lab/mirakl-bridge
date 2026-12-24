# OpenSSF Best Practices: passing level

Answers to every criterion of the passing level of the OpenSSF Best Practices badge
(<https://www.bestpractices.dev/en/criteria/0>), for the maintainer to copy into the form. Checked 2026-12-23 against
the criteria files of `coreinfrastructure/best-practices-badge` (`criteria/criteria.yml`, `config/locales/en.yml`):
67 criteria. The project is registered as [project 18681](https://www.bestpractices.dev/projects/18681) and reached the
passing level on 2026-12-24; the README shows the badge. The entry on that site is the current one.

`R` below is `https://github.com/mhidalgo-lab/mirakl-bridge`, and `B` is `R/blob/main`. A link to a file added by the
same change works once it is on `main`.

## Before registering

`know_secure_design` and `know_common_errors` are statements about the maintainer, who attested both in the form on
2026-12-24.

Private vulnerability reporting was off when this was first checked. The owner turned it on the same day
(`gh api repos/mhidalgo-lab/mirakl-bridge/private-vulnerability-reporting` answered `{"enabled":true}`).

## Repository settings

A ruleset for `main`, decided by the owner and active since 2026-12-23: no force push or deletion, a pull request with
0 approvals, the CI and Security checks required, admins may bypass on pull requests. No passing criterion depends on
it.

## Basics

| Criterion | Answer | Evidence |
|---|---|---|
| `description_good` | Met | `B/README.md` |
| `interact` | Met | `B/README.md` (install), `B/CONTRIBUTING.md` (bugs, requests, contributions) |
| `contribution` | Met | `B/CONTRIBUTING.md` (pull requests) |
| `contribution_requirements` | Met | `B/CONTRIBUTING.md`, `B/AGENTS.md`, `B/docs/dev/tool-conventions.md` |
| `floss_license` | Met: Apache-2.0 | `B/LICENSE` |
| `floss_license_osi` | Met | `B/LICENSE` |
| `license_location` | Met | `B/LICENSE`, `B/NOTICE` |
| `documentation_basics` | Met | `B/docs/guide/quickstart-local.md`, `B/docs/guide/self-hosting.md` |
| `documentation_interface` | Met: tools, configuration, CLI and the admin HTTP API | `B/docs/reference/tools.md`, `B/docs/guide/configuration.md`, `B/docs/reference/admin-api.md` |
| `sites_https` | Met | GitHub, npm and `ghcr.io` are https only |
| `discussion` | Met: GitHub issues and pull requests | `R/issues` |
| `english` | Met | `B/README.md` |
| `maintained` | Met | `R/commits/main`, `R/releases` |

## Change control

| Criterion | Answer | Evidence |
|---|---|---|
| `repo_public` | Met | `R` |
| `repo_track` | Met: git | `R/commits/main` |
| `repo_interim` | Met | `R/commits/main` |
| `repo_distributed` | Met: git | `R` |
| `version_unique` | Met | `R/releases` |
| `version_semver` | Met | `B/apps/cli/CHANGELOG.md` |
| `version_tags` | Met: `vX.Y.Z` | `R/tags` |
| `release_notes` | Met: written changesets, not the git log. The root `CHANGELOG.md` points to them, because the site looks for that file | `B/apps/cli/CHANGELOG.md`, `R/releases` |
| `release_notes_vulns` | N/A: no release has fixed a vulnerability with a CVE or advisory | `R/security/advisories` |

## Reporting

| Criterion | Answer | Evidence |
|---|---|---|
| `report_process` | Met | `B/CONTRIBUTING.md` |
| `report_tracker` | Met | `R/issues` |
| `report_responses` | Met: no bug report received yet (the only issue is Renovate's dashboard) | `R/issues` |
| `enhancement_responses` | Met: no request received yet | `R/issues` |
| `report_archive` | Met | `R/issues?q=is%3Aissue` |
| `vulnerability_report_process` | Met | `B/SECURITY.md` |
| `vulnerability_report_private` | Met: GitHub private vulnerability reporting is on | `B/SECURITY.md`, `R/security/advisories/new` |
| `vulnerability_report_response` | N/A: no report received. The policy says 7 days | `B/SECURITY.md` |

## Quality

| Criterion | Answer | Evidence |
|---|---|---|
| `build` | Met: `pnpm build` | `B/package.json` |
| `build_common_tools` | Met: pnpm, tsdown, TypeScript | `B/package.json` |
| `build_floss_tools` | Met | `B/package.json` |
| `test` | Met: Vitest, `pnpm test` | `B/CONTRIBUTING.md`, `B/.github/workflows/ci.yml` |
| `test_invocation` | Met | `B/package.json` |
| `test_most` | Met: every tool has behaviour and hostile-text tests; coverage is not measured as a number here | `B/docs/dev/testing.md` |
| `test_continuous_integration` | Met | `R/actions/workflows/ci.yml` |
| `test_policy` | Met | `B/CONTRIBUTING.md`, `B/AGENTS.md` |
| `tests_are_added` | Met | `R/pulls?q=is%3Apr+is%3Amerged` |
| `tests_documented_added` | Met | `B/CONTRIBUTING.md` |
| `warnings` | Met: TypeScript strict and Biome | `B/tsconfig.base.json`, `B/biome.json` |
| `warnings_fixed` | Met: `pnpm lint` and `pnpm typecheck` fail CI on errors; a few Biome warnings remain in tests and two sources | `B/.github/workflows/ci.yml` |
| `warnings_strict` | Met | `B/tsconfig.base.json` |

## Security

| Criterion | Answer | Evidence |
|---|---|---|
| `know_secure_design` | Met, attested by the maintainer. Supporting material: threat model and ADRs | `B/docs/THREAT_MODEL.md`, `B/docs/adr` |
| `know_common_errors` | Met, attested by the maintainer. Supporting material: ASVS mapping, hostile-text tests | `B/docs/security/asvs-l2.md` |
| `crypto_published` | Met: TLS, AES-256-GCM, SHA-256, HMAC, PBKDF2, RS/ES signatures | `B/docs/security/cryptography.md` |
| `crypto_call` | Met: Web Crypto and `jose`; nothing re-implemented | `B/docs/security/cryptography.md` |
| `crypto_floss` | Met | `B/docs/security/cryptography.md` |
| `crypto_keylength` | Met: 256-bit keys and tokens | `B/docs/security/cryptography.md` |
| `crypto_working` | Met: no MD4, MD5, DES, RC4; no SHA-1 for security | `B/docs/security/cryptography.md` |
| `crypto_weaknesses` | Met | `B/docs/security/cryptography.md` |
| `crypto_pfs` | Met: TLS comes from the platform, the proxy or Cloudflare; TLS 1.3 gives forward secrecy | `B/docs/guide/self-hosting.md` |
| `crypto_password_storage` | N/A: no passwords are stored; people sign in at an identity provider | `B/docs/adr/0022-identity-and-admin-panel.md` |
| `crypto_random` | Met: platform CSPRNG only | `B/packages/auth/src/tokens.ts`, `B/packages/storage/src/ids.ts` |
| `delivery_mitm` | Met: npm and `ghcr.io` over https, npm provenance, signed image with attestations | `B/docs/guide/self-hosting.md`, `B/docs/dev/releasing.md` |
| `delivery_unsigned` | Met: no hash is fetched over http | `B/.github/workflows/security.yml` |
| `vulnerabilities_fixed_60_days` | Met: none known (Scorecard Vulnerabilities 10); `pnpm audit` and Renovate | `B/.github/workflows/security.yml`, `B/renovate.json` |
| `vulnerabilities_critical_fixed` | Met: none to date | `R/security/advisories` |
| `no_leaked_credentials` | Met: gitleaks on the full history, secret scanning with push protection | `B/.github/workflows/security.yml` |

## Analysis

| Criterion | Answer | Evidence |
|---|---|---|
| `static_analysis` | Met: CodeQL (security-extended) and Biome on every pull request | `B/.github/workflows/security.yml` |
| `static_analysis_common_vulnerabilities` | Met: CodeQL | `B/.github/workflows/security.yml` |
| `static_analysis_fixed` | Met: no open code scanning alert on 2026-12-23 | `R/security/code-scanning` |
| `static_analysis_often` | Met: every push and pull request, and weekly | `B/.github/workflows/security.yml` |
| `dynamic_analysis` | Met: fast-check property tests run in every CI run. A ZAP baseline scan runs weekly and on each release | `B/packages/auth/test/seal.test.ts`, `B/packages/core/test/paging.test.ts`, `B/.github/workflows/dast.yml` |
| `dynamic_analysis_unsafe` | N/A: no memory-unsafe language | `B/package.json` |
| `dynamic_analysis_enable_assertions` | Met: tests run with their assertions and input schemas on | `B/vitest.config.ts` |
| `dynamic_analysis_fixed` | Met: no finding is open; the ZAP scan of 2026-12-23 reported 0 failures and 0 warnings | `R/actions/workflows/dast.yml` |
