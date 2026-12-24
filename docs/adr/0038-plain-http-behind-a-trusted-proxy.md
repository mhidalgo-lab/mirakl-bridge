# ADR-0038: `serve` refuses plain http that a trusted proxy reports

- Status: accepted
- Date: 2026-12-24

## Context

`serve` speaks plain HTTP and TLS is the job of a reverse proxy (ADR-0012), so the server cannot see whether a client
used https. A proxy that forwards plain requests lets device tokens and marketplace data cross the network in clear, and
nothing fails. The Worker already refuses http by its request URL. The owner decided on 2026-12-24 that `serve` refuses
such a request by default. This changes what an existing deployment does, so it needs a record (ADR-0035).

## Decision

When `MB_PUBLIC_URL` is https, a request is refused if its connection comes from an address in `MB_TRUSTED_PROXIES` and
its `X-Forwarded-Proto` header holds `http`.

- **Who is believed.** Only a configured trusted proxy, the same list that is believed about `X-Forwarded-For`. From any
  other address the header is ignored. With `MB_TRUSTED_PROXIES` empty nothing is checked.
- **No header, no change.** A proxy that does not send it keeps working, and so does a request with any other value.
- **Several values** (a repeated header, or a chain of proxies that appends): `http` anywhere refuses. A chain does not
  say which value is the client's. A client that sends its own `http` only gets its own request refused.
- **`/healthz` is exempt**, so a load balancer may probe over http. A health check on the loopback address sends no
  header and is unaffected anyway.
- **Every other path is refused with an error, never a redirect**: 421 `MB_HOST_REFUSED`, the status and code of the
  Worker's refusal. That includes browser pages. A correctly configured proxy redirects those itself, so one that
  reaches the server marked `http` means the proxy is misconfigured. If the proxy reports `http` for https requests, a
  redirect from the server would loop and hide the cause; an error shows it.
- **The operator is told** in the error's hint and in one `warn` line a minute at most, which names the header and the
  nginx directive that fixes it. The line holds nothing of the request.
- **No setting turns it off.** The proxy is the operator's own: making it send the client's scheme, or no
  `X-Forwarded-Proto` at all, restores the old behaviour.

## Alternatives

- Warn only: the token has already crossed the network, and a warning is easy to miss.
- Redirect browser pages: see above. It also adds a path classification to the server that the proxy already has.
- Read `Forwarded` (RFC 7239) as well: the proxies the guide shows send `X-Forwarded-Proto`. A proxy that sends only
  `Forwarded` is not checked.

## Consequences

- A deployment that lists its proxy in `MB_TRUSTED_PROXIES` and whose proxy sends `X-Forwarded-Proto: http` for https
  clients stops being served after the upgrade, `/healthz` excepted. The usual cause is a proxy behind another TLS
  proxy or load balancer that sets the header from its own plain connection.
- A deployment without `MB_TRUSTED_PROXIES`, or whose proxy sends nothing, gets no protection from this. The guide asks
  for both, and for the proxy to refuse API paths over http itself.
- The refusal does not undo the leak: the hint says to revoke a token that was sent over http.
