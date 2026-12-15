---
id: P2-15
title: Instance URL policy for servers
status: done
priority: medium
depends: [P2-04]
adr: [0007]
---

## Scope

https only; the API base under `mirakl.net` or an explicitly allowed custom domain; optional refusal of private addresses; authentication host per environment.

## Acceptance

- [x] Enforced on create and on every boot
  - core done: `serverInstanceProblems(apiBase, policy)`, `allowedDomainProblems`, `serverTokenUrlProblems`,
    `tokenUrlForEnvironment`. Create done: `POST /instances` runs them (plus `deps.resolvesToPrivate`, credentials/query/fragment refused as typed, `environment` or `tokenUrl`). Boot check done: `serve` runs `checkInstances` and refuses to start, listing every instance that breaks the policy; the Node host resolves names (`dns.lookup` with all addresses) and checks them with `isPrivateAddress` (not in test mode with a test endpoint, where nothing leaves the machine).
- [x] Loopback allowed only in test mode
- [x] Private and special IP ranges refused unless `allowPrivateAddresses` (public IP literals never allowed)
