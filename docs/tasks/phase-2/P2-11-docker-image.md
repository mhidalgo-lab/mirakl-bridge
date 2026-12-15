---
id: P2-11
title: Docker image
status: doing
priority: medium
depends: [P2-06]
adr: []
---

## Scope

`docker/`: distroless or slim Node image, non-root, read-only root filesystem, volume for the database, healthcheck.

## Acceptance

- [ ] SBOM and provenance attached; image signed (configured in `docker.yml` `publish`: `provenance: mode=max`,
      `sbom: true`, cosign keyless by digest, verified in the job; can only be confirmed by the first real release run)
- [x] Smoke test: start, call `whoami` against the fake instance, stop (`pnpm smoke:docker`, run in CI by `docker.yml`)
- [x] Distroless Node 24 base pinned by digest, non-root (65532), `--read-only` root with `/data` as the only writable
      path, healthcheck with Node itself, no secrets baked in, `.dockerignore`
- [x] `admin` commands work in the container against the same volume (documented in the self-hosting guide)
- [x] Vulnerability scan (Trivy): reported on every run, failing on the weekly run for fixable HIGH or CRITICAL
      findings; not failing pull requests, because a finding in the base image is fixed only by a new base digest
