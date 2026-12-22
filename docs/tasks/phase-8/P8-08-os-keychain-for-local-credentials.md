---
id: P8-08
title: OS keychain for local credentials
status: in-progress
priority: medium
depends: [P1-06]
adr: [0011, 0027]
---

## Scope

macOS Keychain, Windows Credential Manager, Secret Service; a stored key bound to the instance it was stored for.

## Acceptance

- [ ] Verified on each OS
  - Linux: round trip passed against GNOME Keyring 46 on an isolated session bus; locked keyring and missing bus checked.
  - Windows: only the script and a lookup of a missing item were run (Windows PowerShell 5.1). Store, read and delete
    wait for the CI round trip.
  - macOS: not run. Waits for the CI round trip.
