---
"mirakl-bridge": minor
---

`serve` now refuses plain http that your reverse proxy reports (ADR-0038). When `MB_PUBLIC_URL` is https, a request from
an address in `MB_TRUSTED_PROXIES` with `X-Forwarded-Proto: http` gets 421 `MB_HOST_REFUSED` on every path but
`/healthz`.

**Before you upgrade, if you set `MB_TRUSTED_PROXIES`, check what your proxy sends in `X-Forwarded-Proto`.** It must be
the scheme the client used (nginx: `proxy_set_header X-Forwarded-Proto $scheme;` on the TLS server). A proxy behind
another TLS proxy or load balancer often reports `http` for https clients: pass the outer header on, or send none. No
header changes nothing. The self-hosting guide has new nginx and Caddy examples and requires TLS 1.2 or later.
