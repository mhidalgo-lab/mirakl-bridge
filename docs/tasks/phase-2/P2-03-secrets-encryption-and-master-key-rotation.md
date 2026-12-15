---
id: P2-03
title: Secrets encryption and master-key rotation
status: done
priority: high
depends: [P2-01]
adr: [0011, 0012]
---

## Scope

Envelope encryption (per-row data key, AES-GCM, master key from the environment, never in the database) for API keys, operator tokens and OAuth client secrets; rotation re-wraps data keys.

## Acceptance

- [x] Master key versioned; rotation command with progress and resumable batches
  (`mirakl-bridge admin key rotate`: re-wraps under `MB_MASTER_KEY` with older keys in `MB_MASTER_KEY_PREVIOUS`, progress on stderr, SIGINT-safe, run again to resume; `admin key generate --version N` makes a key)
- [x] A wrong or missing key fails closed with a clear hint
- [x] Secrets never leave storage unwrapped except into a `Secret`
- [x] A sealed secret is bound to its credential id, instance and role (`credentialAad`): a row repointed at another instance or role no longer opens
- [x] Rotation goes on past a bad row and returns `{ rewrapped, failed: [{ id, code, message, hint }] }`; each row is written with a compare-and-set on its sealed value, so a secret replaced meanwhile is never overwritten (the CLI exits 1 when any row failed)

## Remaining

- Done: the rotation command and the boot-time check (`serve` opens every stored secret with the configured keys and refuses to start, naming the credential, when one cannot be opened).
