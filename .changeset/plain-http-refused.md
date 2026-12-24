---
"mirakl-bridge": minor
---

`serve` now refuses plain http that your reverse proxy reports (ADR-0038). When `MB_PUBLIC_URL` is https, a request from
an address in `MB_TRUSTED_PROXIES` with `X-Forwarded-Proto: http` gets 421 `MB_HOST_REFUSED` on every path but
`/healthz`.

**Before you upgrade, if you set `MB_TRUSTED_PROXIES`, check what your proxy sends in `X-Forwarded-Proto`.** It must be
the scheme the client used (nginx: `proxy_set_header X-Forwarded-Proto $scheme;` on the server that ends TLS). These
report `http` for https clients and would now refuse them:

- Traefik behind a TLS load balancer without that balancer in `forwardedHeaders.trustedIPs`;
- nginx with `$scheme` behind another TLS proxy, a load balancer or `cloudflared` over http;
- Caddy without `trusted_proxies` behind another proxy, a load balancer or `cloudflared` over http;
- a chain that appends values (`https, http`): `http` anywhere counts.

The guide's "Plain http" section has the fix for each. No header changes nothing. The self-hosting guide has new nginx and Caddy examples and requires TLS 1.2 or later.
