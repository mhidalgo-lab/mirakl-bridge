---
id: P2-03
title: Secrets encryption and master-key rotation
status: todo
priority: high
depends: [P2-01]
adr: [0011, 0012]
---

## Scope

Envelope encryption (per-row data key, AES-GCM, master key from the environment, never in the database) for API keys, operator tokens and OAuth client secrets; rotation re-wraps data keys.

## Acceptance

- [ ] Master key versioned; rotation command with progress and resumable batches
- [ ] A wrong or missing key fails closed with a clear hint
- [ ] Secrets never leave storage unwrapped except into a `Secret`
