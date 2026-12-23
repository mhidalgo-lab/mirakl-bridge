---
id: P9-10
title: Transport security at the edge
status: todo
priority: medium
depends: [P9-06]
adr: []
---

## Scope

Open rows of `docs/security/asvs-l2.md`: V4.1.2, V12.1.1, V12.1.2, V12.2.1, V12.3.1, V12.3.3.

## Risk

TLS is the operator's proxy or Cloudflare. A weak protocol setting, a redirect that answers API clients, or a plain
link between the proxy and `serve` on a shared network exposes device tokens and marketplace data.

## Proposed change

- Self-hosting guide: require TLS 1.2 or later with the proxy's modern cipher defaults, with a tested nginx and Caddy
  example. Redirect only browser paths (`/`, `/admin`, `/account`, `/auth`); answer `/w/*`, `/oauth/*` and
  `/admin/api/*` over http with an error.
- Guide: say that the proxy-to-server link must stay on loopback or one host, or be encrypted by the network.
- Cloudflare guide: set the zone's minimum TLS version (1.2) for a custom domain.
- Decide whether `serve` should refuse requests a trusted proxy marks `X-Forwarded-Proto: http` when the public URL
  is https. This changes behaviour for existing proxies: it needs an ADR.

## Acceptance

- [ ] Guide states protocol versions and cipher policy, and the proxy examples follow it
- [ ] The examples do not redirect API paths
- [ ] The rows are updated in `docs/security/asvs-l2.md`
