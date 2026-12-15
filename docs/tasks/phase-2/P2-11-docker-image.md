---
id: P2-11
title: Docker image
status: done
priority: medium
depends: [P2-06]
adr: []
---

## Scope

`docker/`: distroless or slim Node image, non-root, read-only root filesystem, volume for the database, healthcheck.

## Acceptance

- [x] SBOM and provenance attached; image signed: confirmed on the first release run (0.3.0, `docker.yml` run
      49625242263): `ghcr.io/mhidalgo-lab/mirakl-bridge:0.3.0` and `:latest` carry an SPDX SBOM and SLSA provenance
      (`mode=max`), and the digest is signed with cosign keyless and verified in the job
- [x] Smoke test: start, call `whoami` against the fake instance, stop (`pnpm smoke:docker`, run in CI by `docker.yml`)
- [x] Distroless Node 24 base pinned by digest, non-root (65532), `--read-only` root with `/data` as the only writable
      path, healthcheck with Node itself, no secrets baked in, `.dockerignore`
- [x] `admin` commands work in the container against the same volume (documented in the self-hosting guide)
- [x] Vulnerability scan (Trivy): reported on every run, failing on the weekly run for fixable HIGH or CRITICAL
      findings; not failing pull requests, because a finding in the base image is fixed only by a new base digest

## Notes

- The base images moved from Debian 12 to Debian 13 (`node:24-trixie-slim`, distroless `nodejs24-debian13:nonroot`)
  before the first publish: the newest debian12 distroless digest still had a fixable CRITICAL OpenSSL finding, which
  the publish job refuses. The 0.3.0 image had no fixable HIGH or CRITICAL findings.
