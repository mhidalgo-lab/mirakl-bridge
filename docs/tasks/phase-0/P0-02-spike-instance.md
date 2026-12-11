---
id: P0-02
title: Spike: API behaviour on a test instance
status: todo
depends: [P0-01]
adr: [0006, 0007]
---

Run read-only checks against the available staging instance, locally only (ADR-0015), and record conclusions in
RESEARCH.md in our own words, without naming the instance or copying any of its data.

```sh
# add the instance host and the client's names to .denylist.local first
MB_LIVE_URL=https://<instance> MB_LIVE_TOKEN=<token> pnpm spike:instance
# or MB_LIVE_API_KEY (+ MB_LIVE_ROLE=operator), or MB_LIVE_OAUTH_CLIENT_ID + MB_LIVE_OAUTH_CLIENT_SECRET
```

The script prints statuses, content types, rate-limit header names and field presence counts only; results stay in
`spikes/instance/results/` (gitignored).

## Acceptance

- [ ] Credential kinds accepted for operator calls (raw API key, token, OAuth) and their 401/403 shapes
- [ ] 403 vs 404 for disabled APIs (shipments, channels, additional fields)
- [ ] Rate-limit behaviour: status, headers, `Retry-After`
- [x] Field presence for every field marked to-verify (orders, shipments tracking, shops, attributes, imports)
- [ ] Operator synchronisation import paths (H02/H03, PM02/PM03, VL02/VL03) and the P44 report path
- [x] Customer fields used by the opt-in customer block (ADR-0013) present as expected
- [ ] Operator raw API keys: if refused on the instance, add a `whoami` hint (decision 3)
- [ ] Fake instance and normalisation updated to match; live suite passes locally

Progress (2026-12-11): first run with operator and front-office tokens (Bearer); findings in RESEARCH.md
(**Observed**). Still open: raw operator API key, OAuth, 401/403/404/429 shapes, P44 and the synchronisation import
paths, `pnpm test:live`.

OAuth (2026-12-11): the client tried was refused as `invalid_client` on both authentication hosts, with the
credentials in the form body and in a Basic header, and with id and secret swapped. Needs a client confirmed by the
instance's administrator (exists for this environment, current secret, client credentials allowed). The spike now
tests the token exchange first and reports the token server's status and standard OAuth error code.
