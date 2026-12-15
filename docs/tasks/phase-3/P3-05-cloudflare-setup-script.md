---
id: P3-05
title: Cloudflare setup script
status: done
priority: medium
depends: [P3-01, P3-02]
adr: [0021]
---

## Scope

`pnpm cf:setup`: creates D1, secrets, master key, first owner link; re-runnable; Windows-friendly.

## Acceptance

- [x] Idempotent; prints next steps; never prints a secret (the one-time, one-hour first-owner code in the printed link is the owner-accepted exception, ADR-0021; keys and tokens are never printed)

## Done

`pnpm cf:setup` (`scripts/cf-setup.ts`, `scripts/cf/setup.ts`, `scripts/cf/wrangler.ts`): finds or creates the D1 database,
writes the git-ignored `apps/worker/wrangler.deploy.jsonc`, deploys, stores a generated `MB_MASTER_KEY` through stdin
only when the Worker has none, waits for `/healthz`, and makes the first-owner link. Re-running creates no second
database, never replaces a key, reuses a key file left by an interrupted run. Wrangler is the repository's own, started
by Node without a shell (Windows-friendly) behind an injectable runner; `scripts/test/cf-setup.test.ts` runs it against a
fake and asserts that the key is in no argument and no output, that only the code's hash is sent to D1, and idempotency.
`--exact-limiter` writes the `LIMITER` binding and migration `v1` for `CredentialLimiter` (class not implemented here).

Owner decisions recorded: the master key is saved to `apps/worker/.mb-master-key.env` (mode 0600, git-ignored) with a
warning to move it into a password manager, and is never printed. The first owner comes from a one-time link
`https://<url>/admin/bootstrap#<code>`: only the SHA-256 hash and a one-hour expiry are stored in the `settings` row
`bootstrap.code`; the code sits in the URL fragment, the page is under a nonce-bound CSP, `POST /admin/api/v1/bootstrap`
consumes the code with one conditional delete and refuses every failure alike (counted toward the failure limit).
**Accepted deviation from "never prints a secret":** the printed link carries a short-lived, single-use code (recorded in
[ADR-0021](../../adr/0021-worker-operations.md)); the master key and tokens are never printed. Guide:
[cloudflare.md](../../guide/cloudflare.md).
