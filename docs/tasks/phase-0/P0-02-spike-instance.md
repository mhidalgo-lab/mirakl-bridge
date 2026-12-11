---
id: P0-02
title: Spike: API behaviour on a test instance
status: done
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

- [x] Credential kinds accepted for operator calls (token, OAuth; raw operator keys deprecated) and the 401 shape
- [ ] 403 shape (needs a shop API key) and the answer of a disabled API (every API called was enabled)
- [x] 404 shape for an unknown id
- [ ] Rate-limit behaviour: no rate-limit headers on success (observed); 429 not provoked on purpose
- [x] Field presence for every field marked to-verify (orders, shipments tracking, shops, attributes, imports)
- [ ] Product import reports read on a real instance: P44 (lines) or P47 (source file), whichever the status says
- [ ] Operator synchronisation import paths (H02/H03, PM02/PM03, VL02/VL03): the instance tried has none
- [x] Customer fields used by the opt-in customer block (ADR-0013) present as expected
- [x] Operator raw API keys: deprecated by Mirakl, new ones cannot be created; keep accepting existing keys, no
  `whoami` hint (decision 3)
- [x] OAuth client credentials: works, on the authentication host of the instance's environment
- [x] Fake instance and normalisation updated to match; live suite passes locally (4 of 4, OAuth)

Progress (2026-12-11): first run with operator and front-office tokens (Bearer); findings in RESEARCH.md
(**Observed**). Then 401 and 404 shapes and the live suite. Found by the spike: the import tool asked for the
lines report (P44) when only the source-file report (P47) existed; it now reads the one the status names.

OAuth (2026-12-11): the client was refused as `invalid_client` on `auth`, `auth-test` and `auth-preprod`, and
accepted on `auth-dev`: the host follows the instance's environment. The spike tests the token exchange first,
reports the token server's status, the standard OAuth error code and the token response's shape, and lists the
other hosts to try.

Closed (2026-12-11) for the first release. The unchecked items need access the instance tried does not give (a
seller key, a disabled API, synchronisation imports) or would load it (429); they stay open in RESEARCH.md and the
tools already handle those answers defensively.
