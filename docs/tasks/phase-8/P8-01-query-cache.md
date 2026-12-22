---
id: P8-01
title: Query cache
status: done
priority: medium
depends: [P2-18]
adr: [0025]
---

## Scope

Per-credential cache for reference data, hierarchies, attributes and shop lists; shared tier on Workers; single flight within a request only.

## Acceptance

- [x] Cache hits say so in `meta`; TTL per operation

## Notes

Off by default (`MB_CACHE`, ADR-0025). Not measured: CPU cost on the Workers Free plan, and the shared tier on a real
deployment with a custom domain (tested under workerd only).
