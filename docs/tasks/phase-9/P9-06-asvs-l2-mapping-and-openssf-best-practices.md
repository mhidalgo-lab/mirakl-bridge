---
id: P9-06
title: ASVS L2 mapping and OpenSSF Best Practices
status: done
priority: medium
depends: [P9-01]
adr: []
---

## Scope

ASVS 5.0 L2 rows mapped; OpenSSF badge; Scorecard items fixed.

## Acceptance

- [x] Open rows have tasks

## Done (2026-12-23)

- `docs/security/asvs-l2.md`: the 253 requirements of ASVS 5.0.0 levels 1 and 2: 146 met, 39 partly, 2 not met,
  66 not applicable (after an independent review). Every row that is partly or not met names a task (P9-10 to P9-14) or an accepted risk (A1 to A10).
- Fixed on the way, each with its test: CSP and `X-Frame-Options` on MCP answers; admin and panel failed sign-ins
  counted by the same address bucket as MCP; the Worker refuses plain http when published over https and sends the
  security headers on its own answers; the `serve` adapter's own answers carry them; the consent
  page states the 90-day lifetime; the image builds with a hash-pinned pnpm at the declared version (it was 12.26.0
  against 12.30.1).
- `docs/security/openssf-best-practices.md`: the 67 passing criteria with answers and evidence.
- `.github/workflows/scorecard.yml`.
- OpenSSF Scorecard 5.7.0 (`ghcr.io/ossf/scorecard@sha256:70b14bcf41b0a1dda48742257a95bf284f81a6dca866e5c96e3f533bb102666f`)
  against `main` at `9fa2a3d`, before this change: 6.4 of 10.

| Check | Score | Note |
|---|---|---|
| Binary-Artifacts | 10 | |
| Branch-Protection | 0 | repository setting, below |
| CI-Tests | 10 | |
| CII-Best-Practices | 0 | registering needs the maintainer's account |
| Code-Review | 0 | needs a second person |
| Contributors | 3 | one organisation |
| Dangerous-Workflow | 10 | |
| Dependency-Update-Tool | 10 | |
| Fuzzing | 10 | |
| License | 10 | |
| Maintained | 0 | the repository is under 90 days old |
| Packaging | not scored | publishing runs in a reusable workflow of another repository |
| Pinned-Dependencies | 9 | the image's `npm install` of pnpm; fixed here, not re-measured |
| SAST | 10 | |
| Security-Policy | 4 | `SECURITY.md` has no link; it is rewritten by P9-05 |
| Signed-Releases | 2 | releases before 0.8.1 are unsigned; it rises with new releases |
| Token-Permissions | 10 | warns about the write permissions of `release.yml`, which publishing needs |
| Vulnerabilities | 10 | |

## Open (owner decisions and settings)

- Private vulnerability reporting: on since 2026-12-23 (it was off).
- Branch ruleset on `main`, agreed by the owner, to be added after the Phase 9 merges (not active yet): no force push
  or deletion, pull request with 0 approvals, CI and Security checks required, admin bypass on pull requests. Before
  adding it, confirm that the release version pull request gets the checks, or it can only merge by bypass.
  `Code-Review` and the higher `Branch-Protection` tiers stay unmet with one maintainer.
- Release immutability (Settings, General, Releases): protects published assets and tags. Confirm first that the
  shared release workflow attaches every asset before it publishes.
- Register at bestpractices.dev, after the points in "Before registering" of the OpenSSF document.
- The DAST workflow had no run on 2026-12-23. A release published by the release workflow's `GITHUB_TOKEN` does not
  start its `release` trigger; check the first scheduled run.
