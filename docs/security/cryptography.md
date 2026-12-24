# Cryptography inventory

Every cryptographic operation of the team server (`mirakl-bridge serve`) and the admin tooling, where it lives, and what
it assumes. The local stdio mode has no cryptography of its own (it holds credentials in process memory, taken from the
environment or from the operating system's keychain, ADR-0027, which does the storage and its encryption, and sends
them over TLS to Mirakl). Everything here uses the Web Crypto API (`crypto.subtle`, `crypto.getRandomValues`)
and `btoa`/`atob`, never `node:crypto`, so the same code runs on Node and on Workers (ADR-0004, enforced by
`scripts/check-runtime-imports.ts`). No algorithm is configurable; there is no custom cryptography.

See also: [logging](logging.md), [data protection](data-protection.md), [threat model](../THREAT_MODEL.md).

## Summary

| Operation | Algorithm | Where | Protects |
|---|---|---|---|
| Sealing a Mirakl secret | AES-256-GCM, fresh 256-bit data key, 96-bit iv, associated data `mb-ct:v1:<credential id>` | `packages/auth/src/seal.ts` (`seal`, `unseal`) | the API key, token or OAuth client secret at rest |
| Wrapping the data key | AES-256-GCM under the master key, 96-bit iv, associated data `mb-dk:v1:<credential id>` | `seal.ts` (`wrap`, `unwrap`, `rewrap`) | the data key at rest |
| Master key | 32 random bytes, versioned, from the environment | `packages/auth/src/keyring.ts` | everything above |
| Device and admin tokens | 32 random bytes from the platform generator | `packages/auth/src/tokens.ts` (`newToken`) | access to a workspace, access to the admin API |
| Token storage and lookup | SHA-256 of the whole token string, lower-case hex | `tokens.ts` (`hashToken`) | tokens at rest |
| Token comparison | constant-time loop over equal-length hex | `tokens.ts` (`timingSafeEqualHex`), used in `packages/http-app/src/mcp.ts` and `admin/api.ts` | timing leaks |
| Moving a database between master keys | Re-wrap of the data key only (`rewrapBetween`): unwrap with the old key, wrap with the new, same associated data | `packages/auth/src/seal.ts`; `apps/cli/src/admin/migrate.ts` | secrets stay sealed during a `serve` to Worker migration |
| One-time first-owner code | 32 random bytes (base64url); only its SHA-256 and a 1-hour expiry are stored; consumed by one conditional delete | `packages/http-app/src/admin/bootstrap-link.ts`; `packages/storage` `bootstrap.consume` | the first-owner link (ADR-0021) |
| Session cookie | 32 random bytes (base64url) after the session id; only the SHA-256 of the secret is stored; compared in constant time | `packages/auth/src/identity/session.ts` | a signed-in browser session |
| CSRF token | HMAC-SHA256 of the session secret over the label `csrf`, compared in constant time | `session.ts` (`csrfTokenFor`, `csrfMatches`) | forged cross-site requests |
| Sealed sign-in state | AES-256-GCM under a key derived with HKDF-SHA256 from the current master key (info `mirakl-bridge signin-state v1`), purpose as associated data, expiry inside the ciphertext, 10 minutes | `packages/auth/src/identity/signin-state.ts` | state, nonce and PKCE verifier between redirect and callback |
| ID-token verification | `jose` (pinned): asymmetric algorithms only, keys from the issuer's JWKS; exact `iss`, `aud`, `exp`, `iat`, `nonce` | `packages/auth/src/identity/jwt.ts` | who a person is, as the provider says |
| PKCE | S256 challenge of a 32-byte verifier | `packages/auth/src/identity` | an intercepted authorization code |
| OAuth codes, access and refresh tokens, DCR client secrets | 32 random bytes (43 base64url characters) with the prefixes `mbc_`, `mbo_`, `mbr_`, `mbs_`; stored as lower-case hex SHA-256 only | `packages/auth/src/oauth/tokens.ts` | MCP clients' access (section 12) |
| OAuth PKCE check | SHA-256 of the verifier, base64url, compared in constant time; `S256` only | `packages/auth/src/oauth/pkce.ts` | an intercepted authorization code |
| Sealed authorization request | AES-256-GCM under a key derived with HKDF-SHA256 from the current master key (info `mirakl-bridge oauth-request v1`), bound to the session id, 10 minutes | `packages/auth/src/oauth/sealed.ts` | the consent form's hidden field |
| Sealed refresh grace | AES-256-GCM under HKDF info `mirakl-bridge oauth-grace v1`, the old token's hash as associated data, 30 seconds | `sealed.ts` | the answer to a concurrent retry of a refresh token |
| Sealing a task result (`MB_TASKS`) | As a Mirakl secret, with associated data that binds the task id, the person and the workspace. Not re-wrapped when the master key changes: it lives 15 minutes, and one sealed under a removed key can no longer be read | `packages/http-app/src/tasks.ts` (`resultAad`) with `seal.ts` | marketplace data in a task result at rest |
| Cache keys (`MB_CACHE`) | SHA-256 over the credential (its secret included), role, instance, operation and full URL | `packages/core/src/mirakl/auth.ts` (`credentialDigest`) | one credential's cached answers and shop names from another; the key reveals nothing |
| Limit keys | HMAC-SHA256, key derived with HKDF info `mirakl-bridge limit-keys v1`, first 32 hex characters | `packages/auth/src/oauth/limit-keys.ts` | counters of the unauthenticated endpoints hold no address |
| Record and request ids | random, not secret | `packages/storage/src/ids.ts`, core `newRequestId` | uniqueness only |
| Transport | TLS, terminated by the reverse proxy (inbound) and by the platform `fetch` (outbound) | deployment; `packages/core/src/outbound.ts` | everything in transit |

## 1. Envelope encryption of Mirakl secrets

**Format.** A sealed secret is the JSON record `{ v: 1, kv, dk, iv, ct }` (`SealedSecret` in
`packages/storage/src/types.ts`), stored as text in `credentials.sealed`:

- `v`: record format version. Anything other than 1 is refused as malformed.
- `kv`: the version number of the master key that wrapped `dk`.
- `dk`: base64url of `iv(12 bytes) || ciphertext(32 bytes) || tag(16 bytes)`, the data key wrapped by the master key.
- `iv`: base64url of the 12-byte iv used for `ct`.
- `ct`: base64url of the AES-GCM ciphertext of the secret (UTF-8) with its 16-byte tag.

**Sealing** (`seal`): for each secret, a new 256-bit data key and a new 96-bit iv are drawn from
`crypto.getRandomValues` (through the injectable `Random`; `webCryptoRandom` by default). The secret is encrypted with
AES-GCM under the data key; the associated data is the ASCII string `mb-ct:v1:` followed by the **credential id**. The
data key is then wrapped with AES-GCM under the master key, with a separate fresh 96-bit iv and the associated data
`mb-dk:v1:` followed by the credential id. The data-key bytes are zeroed after use and the data key is imported as a
non-extractable `CryptoKey`. A data key encrypts exactly one message once, so there is no nonce-reuse question on the
data side; on the master side each wrap uses a random 96-bit iv, which is safe for far more wraps than any team will
ever hold credentials (the collision bound is around 2^32 wraps).

**Why the credential id is associated data.** A sealed record copied into another credential's row, or a record whose
fields were swapped, fails authentication and is refused (`wrong-key`). The id is chosen by the caller before sealing
(`newId('crd')`), which is why `credentials.create` takes it as an input. `credential rotate-secret` seals again under
the same id with a new data key and iv.

**Opening** (`unseal`): the record's shape is checked strictly first (lengths, base64url canonical form, `v`, `kv`), the
master key of version `kv` is looked up (`unknown-version` when it is not configured), the data key is unwrapped, and the
secret decrypted. Any authentication failure becomes one `KeyError('wrong-key')`; no partial data is ever returned. The
result is a core `Secret` (see [logging](logging.md)). Opening happens on every MCP request of a stored workspace
(`resolveAccess`), and once for every credential at `serve` start (`verifySecrets` in `apps/cli/src/serve/boot.ts`), so a
wrong key is found at boot.

**Not hidden by sealing.** `credentials.hint` (the last four characters of a secret of 12 or more characters, else `…`),
`credentials.client_id` (an OAuth client id is not a secret), the role, auth kind and instance of a credential, and the
validation result are stored in clear. See [data protection](data-protection.md).

## 2. The master key

- **Format and size.** `v<N>:<43 base64url characters>`: a version 1 to 1,000,000 and exactly 32 random bytes
  (`parseMasterKey`). `admin key generate [--version N]` makes one from the platform generator (`generateMasterKey`).
- **Source.** The environment only: `MB_MASTER_KEY` (current) and `MB_MASTER_KEY_PREVIOUS` (older keys, comma-separated,
  needed while data keys are still wrapped under them). Never a file, never an argument, never the database. A missing,
  malformed or duplicated-version key stops `serve` and the local admin commands before anything else (fail closed;
  messages name the variable and never print key material, `KeyError`).
- **In memory.** Each key is imported once as a non-extractable AES-GCM `CryptoKey` and kept in a module-private
  `WeakMap` keyed by the `Keyring` object, which is frozen. No exported function returns key bytes. The environment
  variable itself stays in the process environment for the life of the process (`/proc/<pid>/environ` for the same user
  and root), which is the normal limit of environment-supplied secrets.
- **What the key does not do.** It encrypts data keys only; it does not sign anything, and tokens are not derived from it.

**Rotation** (`packages/auth/src/rotate.ts`, `admin key rotate`): `rotateCredentials` lists credentials whose `kv` is not
the current version (`credentials.listNotWrappedWith`) in pages of up to 100 and, for each, unwraps the data key with
the old master key and wraps it again with the current one under a new iv (`rewrap`). **Only `dk` and `kv` change; `iv`
and `ct` stay.** Each credential is updated on its own, so an interruption (signal, crash, error) is safe and the command
is simply run again; rows already on the current version are not listed. It writes an audit row `key.rotate` when it
finishes or is interrupted. The documented order (new key and previous key to the server first, then rotate, then drop the
previous key) is in the [self-hosting guide](../guide/self-hosting.md#15-master-key-rotation).

**Limits to know.** Rotation re-protects the database as it is now. It does not change what an old backup holds: a
backup made before the rotation is still opened by the old key. If a master key is **compromised** (not merely retired),
rotating is not enough: replace the Mirakl secrets themselves (`credential rotate-secret`) and treat old backups as
exposed. Losing the master key makes every stored secret unrecoverable; the only recovery is to enter the secrets again.

## 3. Tokens

- **Generation.** `newToken(kind)`: 32 bytes from `crypto.getRandomValues`, base64url-encoded without padding (43
  characters), prefixed `mbd_` (device) or `mba_` (admin). 256 bits of entropy; the prefix only types the token and lets
  secret scanners recognise it. Admin tokens are also minted by `bootstrapOwner` (`admin init`) and, for the local CLI,
  per command (`openLocal` in `apps/cli/src/admin/transport.ts`: name `local-cli`, 10 minutes, revoked when the command
  ends).
- **Parsing.** `bearerToken` accepts `Authorization: Bearer <1-256 token characters>` only, header length at most 512;
  `tokenKind` requires the exact length and character set before anything is hashed or looked up.
- **Storage.** Only `SHA-256(token)` as 64 lower-case hex characters (`tokens.hash`, unique index). The token is shown once
  (the create response, `--token-only`, or the `init` output) and cannot be recovered. A plain, unsalted, fast hash is
  appropriate because the input is 256 bits of randomness: there is nothing to guess and no dictionary; a slow password
  hash would only cost the server time. A stolen database therefore does not yield usable tokens, but it does yield the
  hashes (useful only to someone who already has the token).
- **Lookup.** The MCP route and the admin API find the token row by its hash (a database index lookup) and then compare
  the stored hash with the computed one using `timingSafeEqualHex` (equal lengths; unequal lengths answer false at once,
  and lengths are public). The comparison is defence in depth: the index lookup is by equality already, and an attacker
  who could measure it would learn only about a hash, not about the token.
- **Lifetime.** Device tokens: 90 days by default (`DEFAULT_DEVICE_TOKEN_TTL_MS`), at most 10 live per user and kind. Admin
  tokens: 30 days by default. `--expires-days` / `expiresInDays` change it. Liveness (`isLive`) is checked in the SQL
  query and again in `resolveAccess` and the admin frame. Revocation is a column (`revoked_at`) and takes effect on the
  next request.
- **Uniform refusal.** Every authentication failure answers the same 401 (`unauthorized()` in `http.ts`), so the response
  does not tell a guesser whether a token exists.

## 4. Pass-through key handling

In a pass-through workspace the caller's Mirakl key arrives in `X-Mirakl-Authorization` (`PASS_THROUGH_HEADER` in
`packages/http-app/src/mcp.ts`): checked against `^[A-Za-z0-9._~+/=:-]{1,512}$`, wrapped at once in `PassThroughSecret`
(a `Secret` whose `hint()` shows nothing), used for that request's connection, and stripped from the request before it
reaches the MCP SDK. It is never sealed, stored, logged or audited. Nothing derived from it is kept either: its limits count per person (limiter key `pt:<workspace id>:<user id>`), so
different keys of one person share one limit and no key material, not even a fingerprint, reaches `limit_windows`,
`limit_leases` or `limit_backoff` (see [data protection](data-protection.md)).

## 5. Randomness

All randomness goes through the injectable `Random` of core (`webCryptoRandom` = `crypto.getRandomValues`): data keys,
ivs, master keys, tokens, record ids (`newId`: 26 base32 characters, 130 bits, secure source), request ids
(`newRequestId`), retry jitter. Tests inject a deterministic source; production never does (`openRuntime` in
`apps/cli/src/serve/boot.ts` passes `webCryptoRandom`).

## 6. Constant-time and uniform behaviour

- Token comparison: `timingSafeEqualHex` (above).
- Master key and secret comparison: none is done by us; GCM authentication is performed by the platform.
- Authentication failures are uniform in body and status. They are not uniform in cost: a request for an unknown workspace
  or token does one failed lookup, while one with a valid token does more work, so timing can in principle tell "valid
  token" from "invalid token". With 256-bit tokens this reveals nothing guessable.

## 7. TLS

- **Inbound.** The server does not terminate TLS (ADR-0012). A reverse proxy or load balancer must, and the server derives
  its security headers from the https `MB_PUBLIC_URL` (HSTS `max-age=31536000; includeSubDomains`). `serve` warns at start
  when `MB_PUBLIC_URL` is `http://` and not loopback, and refuses requests a trusted proxy marks as plain http when it is
  https (ADR-0038). Protocol versions, ciphers and certificates are the proxy's: the
  [guide](../guide/self-hosting.md#tls-versions-and-ciphers) requires TLS 1.2 or 1.3 with forward-secret AEAD suites.
  The proxy-to-server link is plain http and must stay on loopback, one host or an encrypted network.
- **Outbound to Mirakl.** Instance URLs must be `https` (the server policy; `serverInstanceProblems` in
  `packages/core/src/mirakl/endpoints.ts`, loopback only in test mode). Requests go through `outboundFetch`: the platform
  `fetch` with default certificate verification, redirects never followed. OAuth token exchanges go only to one of
  Mirakl's known `https` authentication servers (`KNOWN_TOKEN_URLS`, `serverTokenUrlProblems`). There is no option to
  disable certificate verification and none must be added (Node's `NODE_TLS_REJECT_UNAUTHORIZED=0` in the environment would
  defeat it: do not set it).
- **Outbound to identity providers and to OAuth clients' metadata hosts.** The server makes exactly four kinds of
  outbound request (a fifth, telemetry, only when turned on: below): to Mirakl (above), to the Mirakl authentication server, to the identity providers an operator
  enabled (sign-in, ADR-0022) and, since Phase 5, to the host named by an OAuth client id that is an `https` address
  (ADR-0023). The last is made only while a signed-in person starts an authorization, only to a host allowed by
  `MB_OAUTH_CLIENT_HOSTS` when that is set, and never follows a redirect; it takes at most 5 s and reads at most 16 KiB
  before parsing, accepts JSON only, and on `serve` refuses private addresses unless `MB_ALLOW_PRIVATE_ADDRESSES`
  (`packages/auth/src/oauth/client-fetch.ts`). It sends no cookie, no token and no information about the person. Nothing
  is fetched on the token endpoint.
- **Outbound telemetry (off by default).** With `MB_OTEL=true` one more kind of request: a POST to the configured
  collector, `https` only (plain `http` to loopback only), redirects never followed, the operator's header values as
  `Secret`, no marketplace data (ADR-0029).
- **Remote admin CLI.** `MB_ADMIN_URL` must be `https` (loopback `http` allowed), so the admin token never travels in
  clear text across a network (`remoteSettings` in `transport.ts`).
- **Local database.** No encryption of the SQLite file as a whole: file permissions (mode 0600 on creation, set by
  `openSqliteDriver`) and the host's disk encryption protect it. The sealed secrets are the only fields encrypted by the
  application.

## 8. What is not encrypted, and why

| Data | Why it is plain |
|---|---|
| Audit rows | Names, ids, counts and times only; nothing in them is secret. Encrypting them would not help the reader (an owner) and would break filtering by user and workspace. |
| User names and email addresses, workspace names and slugs, instance URLs | Configuration the server needs to read to route requests; protected by file permissions and backups handling. |
| OAuth client ids, `credentials.hint`, validation results | Not secrets; needed for display and for the OAuth exchange. |
| Token hashes, token names, expiry and last-use times | The hash is not reversible to the token; the rest is metadata. |
| Limit counters (including client addresses in their keys) | Needed by the limiter in a form it can query; see [data protection](data-protection.md) for the caveat. |
| Mirakl responses | Not stored in the clear in the database: they pass through memory to the assistant, and a task result is sealed (Summary). With `MB_CACHE` on, cached reference answers are plain in process memory and, on a Worker, in Cloudflare's cache; they hold no customer data. |
| The master key and the Mirakl secrets in memory | They must be usable to make requests; `Secret` keeps them out of logs and JSON. |

## 9. Assumptions and known limits

- The host operator and anyone with the process environment or a memory dump of the running process can read the master
  key and, by extension, every stored secret. The design protects the database at rest and in backups, not the running
  host from its own administrator.
- The master key is one key for all credentials. Per-credential keys, hardware-backed keys and KMS wrapping are not
  provided (a possible later addition: the `kv` version field and the `Keyring` interface are the seam).
- There is no integrity protection on the database as a whole: an attacker with write access to the file could alter
  grants or workspaces (not forge sealed secrets, which are authenticated). Protect the file.
- Token lookup by an unsalted SHA-256 assumes tokens come only from `newToken`. A deployment that imported tokens of weak
  origin would need a different design; none is possible through the CLI or API.

## 11. Sign-in, sessions and personal keys (ADR-0022)

- **Sessions.** The cookie value is `<session id>.<secret>`, the secret 32 random bytes; the database keeps the SHA-256 of
  the secret and nothing else, so a database read does not give a usable cookie. Every sign-in makes a new session (no
  fixation). The cookie is `__Host-mb_session` (`Secure`, `HttpOnly`, `SameSite=Lax`, `Path=/`); on an `http` loopback
  public address, which is only for tests, it is `mb_session` without `Secure`.
- **CSRF.** Every panel POST carries a token that is a keyed hash of the session secret, so a token from another session or
  another person is refused, and the Origin check applies as well.
- **Sign-in state.** The cookie `__Host-mb_signin` seals the provider, `state`, `nonce`, PKCE verifier and return path with
  a key derived from the master key (not the data key of any credential). It is single-use, bound to the browser that
  started the flow and expires in ten minutes. A master-key rotation that drops the old key cancels only sign-ins in
  progress.
- **Access sign-in value.** With Cloudflare Access enabled, the sign-in page puts 32 random bytes in its Access button
  and in the cookie `__Host-mb_intent` (`HttpOnly`, `SameSite=Lax`, ten minutes); it only shows that the click came from
  this server's page (ADR-0039) and authenticates nobody.
- **Client secrets of providers** (`MB_*_CLIENT_SECRET`) are read as `Secret` and never logged or stored; they are
  environment variables or Worker secrets, not database rows.
- **Personal Mirakl keys** are sealed exactly like shared credentials (section 1), with the credential id as associated
  data; the row is owned by one user and joined in the access query for that user only.
- **Not used:** no password is ever stored, and no provider token (access, refresh, ID) is kept after the callback.

## 10. Worker operations (ADR-0021)

- **Master key on Cloudflare.** `pnpm cf:setup` draws 32 random bytes from the Node platform generator, saves
  `MB_MASTER_KEY=v1:...` to `apps/worker/.mb-master-key.env` (mode 0600, created exclusively, git-ignored) and hands it to
  `wrangler secret put` through standard input, never an argument. It is never printed. The file is the owner's to move
  into a password manager; the Worker secret is the copy the Worker uses.
- **First-owner code.** A fresh 256-bit code per run; the link `https://<url>/admin/bootstrap#<code>` is printed once (the
  one secret the script prints, accepted by the owner), the code never travels in a request line, header or log (the
  browser sends it in a POST body), D1 holds only its hash and expiry, and it is single-use and valid one hour. Every
  refusal is one 401 and counts toward the authentication-failure limit.
- **Scheduled rotation.** The same `rewrap` as the CLI, in steps of 8 credentials, with the cursor and a list of unreadable
  credentials (id, label, error code; never key material) in the `rotation.status` setting.
- **Migration files.** The export bundle and the import SQL hold token hashes, sealed secrets, emails and the audit
  trail but no plaintext secret and no master key: data keys are re-wrapped in memory between two wrappings. Both are
  created with mode 0600, never printed, and meant to be deleted after use.

## 12. OAuth for MCP clients (ADR-0023)

- **Secrets.** Authorization codes (`mbc_`), access tokens (`mbo_`), refresh tokens (`mbr_`) and the client secrets of
  self-registered apps (`mbs_`) are each the prefix and 32 bytes from the platform generator, 43 base64url characters,
  exactly 47 characters in all. `oauthSecretKind` accepts only that exact shape before anything is hashed or looked up.
  Only `SHA-256` as 64 lower-case hex characters is stored (`oauth_codes.hash`, `oauth_tokens.hash`,
  `oauth_clients.secret_hash`); the reasoning of section 3 applies (256 bits of randomness, no dictionary). A client
  secret is shown once at registration and compared by hash in constant time. A self-registered client id is `dcr_` and
  22 base64url characters (16 random bytes); it is not a secret.
- **Devices.** Each consent makes a `tokens` row of kind `device`. Its `hash` is the SHA-256 of 32 random bytes that are
  not kept, so the row cannot be presented as a bearer token; OAuth tokens reach it through their `device` column.
  Revoking the device makes every token of the family useless.
- **Lifetimes.** Code 5 minutes, single use (a second use revokes the device); access token 1 hour; refresh token 30 days,
  replaced on every use; device 90 days. A rotated refresh token stays on its row until its grace has been over for the
  retention period, so a replay is still recognised.
- **Derived keys.** HKDF-SHA256 over the current master key with a 32-byte zero salt and one `info` per purpose:
  `mirakl-bridge signin-state v1` (section 11), `mirakl-bridge oauth-request v1`, `mirakl-bridge oauth-grace v1` and
  `mirakl-bridge limit-keys v1`. The first three give AES-256-GCM keys, the last an HMAC key; the derived keys are
  non-extractable and cached per keyring (`packages/auth/src/oauth/derive.ts`). A sealed value is `v<key version>.<iv>.<ciphertext>`, with the
  expiry inside the ciphertext and `<info>:<context>` (the session id, or the old token's hash) as associated data. A
  master-key rotation that drops the old key cancels only requests and graces in progress (ten minutes and thirty
  seconds at most); limit keys follow the current key, so a rotation resets those counters.
- **Sealed authorization request.** The checked parameters of an authorization request, the session id and the expiry,
  in the form's hidden field. Opened only with the same session id; a request from another session fails to open.
  Nothing is stored server side for it.
- **Sealed refresh grace.** The new access and refresh token of a rotation, kept on the old row for 30 seconds so that a
  concurrent retry by the same client gets the same pair instead of looking like a replay. The old token's hash is the
  associated data, so the blob cannot be moved to another row. Storing the sealed successor (rather than minting again)
  keeps the retry from creating a second live pair.
- **PKCE.** `S256` only, `code_challenge` required, verifier 43 to 128 unreserved characters, compared in constant
  time.
- **Client-metadata fetch.** TLS verification as everywhere (section 7); no redirects, 5 s, 16 KiB, JSON only. It
  authenticates nothing: the document is trusted to the extent that it is served from the host in the client id.
- **Not used:** no JWTs for MCP clients (tokens are opaque), no signing keys, no client assertions.

## 13. Configuration files (ADR-0031)

`admin config export --include-secrets` seals each shared credential's secret under a key made from a passphrase:
PBKDF2-SHA-256 (600 000 iterations, 16-byte random salt, both stated in the file and bounded to 600 000 to 5 000 000 on
import), split by HKDF into a wrapping key and a MAC key. The secrets use the envelope of section 1 under the wrapping
key, with the instance name, API address, token URL, credential name, role, auth kind, client id and shop id as
associated data. HMAC-SHA-256 over the canonical JSON of the whole file is verified before its content is read. The
passphrase has at least 15 characters. PBKDF2 is not memory-hard: whoever holds the file can guess offline, so the
passphrase's strength is what protects it. A file without a passphrase holds no secret and is not authenticated.

## 14. Key lifecycle

Who does what: the **operator** runs the server and holds its environment; an **owner** or **admin** is a role inside it.
The periods marked "recommended" are advice to the operator: **the software enforces no rotation period** for those
items and does not remind anyone. The software does enforce the expiry of what it issues.

| Item | Created | Stored | Rotation or expiry | Revoked | Destroyed | If compromised |
|---|---|---|---|---|---|---|
| Master key | operator: `admin key generate`, or `pnpm cf:setup` | environment or Worker secret; `cf:setup` also writes a file the owner moves to a secret manager | recommended at least once a year, and when somebody who could read it leaves: add the new one, `admin key rotate` (the Worker: scheduled), drop the old one (section 1, 2) | by removing it from the environment after the rotation | operator deletes every copy, after the last backup that needs it has expired | rotate the key **and** replace every Mirakl secret; treat old backups as exposed |
| Data keys | software, one per sealed value | wrapped, beside the value | a new one when the secret is stored or replaced; rotating the master key re-wraps, it does not replace them | with the value | with the row | replace the secret |
| Derived keys (sign-in state, OAuth request and grace, limit keys) | software, from the master key | memory only | with the master key | with the master key | with the process | rotate the master key |
| Device tokens | owner, or the person for themselves | SHA-256 only | expire after 90 days by default (1 to 365); rotate by making a new one and revoking the old | the person, an owner or admin; disabling the person; removing the grant or workspace | the row is purged after the audit retention | revoke it; read the audit log for its use |
| Admin tokens | `admin init` or the setup link, an owner, or an admin for themselves; the local CLI makes one per command | SHA-256 only | 30 days by default (1 to 365); 10 minutes for the local CLI | an owner, or the holder; disabling the holder or making them a member stops it | as device tokens | revoke it; check the audit log for changes made with it |
| Session cookie and CSRF token | software, at sign-in | SHA-256 of the secret; the CSRF token is derived | idle 30 minutes and 12 hours at most by default | sign-out; the person ("sign out others"); an owner or admin; an owner for everyone at once ("end every session"); disabling, demotion, unbinding, erasure | the row is deleted or purged | end the person's sessions |
| Setup code (first owner) | `pnpm cf:setup`, or `admin setup-code` | SHA-256 and expiry | one hour (`setup-code --ttl-minutes`: 1 to 1440), single use | a new run replaces it | when used or purged | run the setup again; if an owner was created by somebody else, start from an empty database |
| OAuth codes, access and refresh tokens | software, on approval | SHA-256 only | 5 minutes, 1 hour, 30 days (replaced at each use); the device 90 days | the person, an owner or admin revokes the device; the app at the revocation endpoint; disabling the app | purged after the audit retention | revoke the device or disable the app |
| Secret of a self-registered app | software, at registration | SHA-256 only | **none**: it does not expire and cannot be replaced | an owner or admin disables the app | only by editing the database (never-approved apps are purged after a day) | disable the app; it registers again |
| Identity provider client secret (`MB_*_CLIENT_SECRET`) | operator, at the provider | environment or Worker secret | recommended as the provider advises, at least once a year: create a new one there, change the setting, restart (one value at a time) | at the provider | at the provider and in the environment | revoke it at the provider at once, then replace it; end sessions if sign-ins are in doubt |
| Telemetry header values | operator, at the collector | environment | the collector's policy | at the collector | operator | revoke at the collector |
| Mirakl credentials (stored and personal) | Mirakl issues them; an owner (or the person, or an admin for them) enters them | sealed | recommended as the marketplace requires, at least once a year: `credential rotate-secret`, or My keys | **in Mirakl**: the software cannot revoke a key; then replace or remove it here | the row is deleted; old values stay in backups | revoke it in Mirakl first, then store a new one |
| Mirakl keys, pass-through and local stdio mode | the person | the request header; the client's configuration, environment or OS keychain | the person's | in Mirakl | `keychain delete`, or edit the configuration | revoke it in Mirakl |
| Export passphrase | the person who exports | not stored | per file | not possible: a written file stays openable | delete the file | replace the secrets the file held |

**What the software does not do:** enforce or remind of a rotation period for the master key, Mirakl credentials or
provider secrets; record when a key was created outside its own database; destroy keys in backups, in the process
environment or in memory (only the raw bytes of a data key are zeroed); detect a compromise; use a KMS or a hardware
module.
