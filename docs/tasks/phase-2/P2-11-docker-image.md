---
id: P2-11
title: Docker image
status: todo
priority: medium
depends: [P2-06]
adr: []
---

## Scope

`docker/`: distroless or slim Node image, non-root, read-only root filesystem, volume for the database, healthcheck.

## Acceptance

- [ ] SBOM and provenance attached; image signed
- [ ] Smoke test: start, call `whoami` against the fake instance, stop
