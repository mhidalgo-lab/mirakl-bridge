---
id: P0-02
title: Spike: API behaviour on a test instance
status: todo
depends: [P0-01]
adr: [0006, 0007]
---

Run read-only checks against a test instance that may be used for an open-source project, and record results in
RESEARCH.md (in our own words, no instance data).

## Acceptance

- [ ] Credential kinds accepted for operator calls (raw API key, token, OAuth) and their 401/403 shapes
- [ ] 403 vs 404 for disabled APIs (shipments, channels, additional fields)
- [ ] Rate-limit behaviour: status, headers, `Retry-After`
- [ ] Field presence for every field marked to-verify (orders, shipments tracking, shops, attributes, imports)
- [ ] Operator synchronisation import paths (H02/H03, PM02/PM03, VL02/VL03) and the P44 report path
- [ ] Fake instance and normalisation updated to match; live suite passes
