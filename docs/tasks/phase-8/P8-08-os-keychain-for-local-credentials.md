---
id: P8-08
title: OS keychain for local credentials
status: done
priority: medium
depends: [P1-06]
adr: [0011, 0027]
---

## Scope

macOS Keychain, Windows Credential Manager, Secret Service; a stored key bound to the instance it was stored for.

## Acceptance

- [x] Verified on each OS
  - Round trips passed in CI on GitHub-hosted macOS, Windows and Linux runners (PR 59).
