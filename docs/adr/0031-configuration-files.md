# ADR-0031: Configuration import and export (Phase 8)

- Status: accepted
- Date: 2026-12-22

## Context

ADR-0021 moves a whole database: it needs an empty target and carries people, tokens and audit. Copying only the
configuration (to staging, to another deployment, or as a second backup) into a server that already has data had no
way but typing it again. P8-05 adds a portable file.

## Decision

**Commands.** `admin config export --out FILE [--include-secrets] [--force]` and
`admin config import --in FILE [--apply] [--update] [--allow-switches]`, with `--passphrase-stdin` or
`--passphrase-env NAME`. **Local database only.** No admin API route is added: with secrets, a remote form would send the
passphrase and the file to the server, needing a new owner-only route with its own body cap, and a Worker bounds the
CPU and the statements of one request (ADR-0020). `--remote` is refused.

**Contents.** Instances, shared credentials, workspaces (switches, groups, quotas, approval policy) and grants. Records
name each other (instance, credential, workspace slug, person's email), with no ids. Never tokens, sessions, identities,
users, OAuth clients, audit, pending writes, counters, settings or members' personal keys. Secrets only with
`--include-secrets` and a passphrase.

**Format.** JSON, `format: mirakl-bridge-config`, `version: 1`. At most 5 MiB, 100 instances, 500 credentials, 500
workspaces, 5000 grants. Unknown fields are refused.

**Cryptography** (`packages/auth/config-file.ts`). PBKDF2-SHA-256, 600 000 iterations (the OWASP figure), 16-byte random
salt; the file states them, and an import accepts 600 000 to 5 000 000. HKDF splits the result into a wrapping key and
a MAC key. Each secret uses the envelope of stored secrets (ADR-0018) under the wrapping key, with instance name, API
address, token URL, credential name, role, auth kind, client id and shop id as associated data. HMAC-SHA-256 over the
canonical JSON of the whole file is checked before the content is read. The passphrase has at least 15 characters.
Memory-hard functions (Argon2id, scrypt) are not in Web Crypto and `packages/auth` is web-only, so PBKDF2 it is.

A file written without a passphrase has no MAC: nothing can prove who wrote it. It may not hold secrets, and a
passphrase given for an unprotected file is an error, so stripping the protection is noticed.

**Import.**

- A dry run unless `--apply`.
- Existing records are kept; `--update` changes a workspace's name, groups, switches, approval policy, locale and quotas,
  a grant, and a credential's secret. It never changes an instance (stored keys are sent to its address), nor a
  workspace's instance, credential, mode or role; what depends on a differing record is skipped.
- A grant the target lacks is added even when its workspace exists and was left as it is.
- A grant whose email nobody has is skipped and reported; people are never created.
- A credential without a secret that the target lacks is skipped, and its stored workspaces with it.
- New instances pass the server's URL policy again, DNS answers included; a refusal refuses the whole file.
- A file never turns on writes, experimental writes, client approval, accounting or customer data without
  `--allow-switches`.
- Everything, audit rows included, is one storage batch (`config.apply`).
- No instance is called, so imported secrets are not probed (unlike P2-13 on create); their validation is empty until
  `admin credential validate`.

## Consequences

- No migration. A new storage method, `config.apply`, on both adapters; a Worker does not use it yet.
- `--passphrase` is refused like the other secret flags.
- Configuring a Worker from a file is not possible yet; ADR-0021 still moves a whole database to an empty one.
