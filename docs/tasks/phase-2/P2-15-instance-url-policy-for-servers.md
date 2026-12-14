---
id: P2-15
title: Instance URL policy for servers
status: todo
priority: medium
depends: [P2-04]
adr: [0007]
---

## Scope

https only; the API base under `mirakl.net` or an explicitly allowed custom domain; optional refusal of private addresses; authentication host per environment.

## Acceptance

- [ ] Enforced on create and on every boot
- [ ] Loopback allowed only in test mode
