---
id: P9-10
title: Transport security at the edge
status: done
priority: medium
depends: [P9-06]
adr: [0038]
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

- [x] Guide states protocol versions and cipher policy, and the proxy examples follow it
- [x] The examples do not redirect API paths
- [x] The rows are updated in `docs/security/asvs-l2.md`

## Done

- `serve` refuses plain http that a trusted proxy reports (ADR-0038): `apps/cli/src/serve/client-address.ts`,
  `packages/http-app/src/app.ts`. Tests: `apps/cli/test/client-address.test.ts`, `apps/cli/test/serve.test.ts`,
  `packages/http-app/test/security-events.test.ts` (also on workerd), `apps/worker/test/worker.test.ts` (the Worker
  ignores the header).
- Guides: TLS 1.2 and 1.3, cipher policy, the proxy-to-server link, nginx and Caddy examples
  (`docs/guide/self-hosting.md`), the zone's minimum TLS version (`docs/guide/cloudflare.md`).
- Both examples ran in throwaway containers (nginx 1.29, Caddy 2.10, test certificate) in front of the built `serve`:
  API paths over http 421 without `Location`, page paths 308, https served, TLS 1.1 and CBC or static-RSA suites
  refused. By hand, not in CI.

## Open

- V12.1.2 for the Worker: Cloudflare's default cipher list has older suites; narrowing it needs a paid add-on. The zone
  settings were not tried on a deployed Worker.
- `serve` cannot tell plain http without `MB_TRUSTED_PROXIES` and `X-Forwarded-Proto`; `Forwarded` (RFC 7239) is not
  read.
- The proxy-to-server link is plain http; the guide requires loopback, one host or an encrypted network.
