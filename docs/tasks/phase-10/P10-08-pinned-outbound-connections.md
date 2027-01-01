---
id: P10-08
title: Connect to the address that was checked
status: todo
priority: low
depends: [P9-02]
adr: []
---

## Scope

`serve` resolves a host name, refuses private addresses, and then `fetch` resolves the name again (threats T19 and T41).
Connect to the address that was checked, with the certificate still verified for the name. Also for the OAuth
client-metadata and identity fetches.

An accepted residual risk today: using it needs control of the DNS of an allowed domain, or a signed-in person, and an
internal target that answers https with a valid certificate for that name. A firewall closes it now.

## Limits

- Node only, in `apps/cli`. On Workers the platform connects.
- All checked addresses stay usable when one is down. Proxies and the loopback test mode keep working.

## Open questions

- A dispatcher for the built-in `fetch`, which needs a matching `undici` dependency, or `node:https`.
- The external review (P9-02) may raise its priority.

## Acceptance

- [ ] A name that answers differently the second time cannot reach a private address
- [ ] T19 and T41 updated
