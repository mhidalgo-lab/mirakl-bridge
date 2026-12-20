# ADR-0021: Worker operations (Phase 3)

- Status: accepted
- Date: 2026-12-15

## Context

ADR-0019 fixed how the Worker runs. Running it needs more than code: someone has to create the database and the master
key, get the first owner in, keep keys rotated within the Free plan's per-invocation limits, and, for teams that start
on `serve`, move their data. Each of these adds commands, routes, settings and files that people script against, so
they are contracts. One of them (the first-owner link) widens what ADR-0018 says the server serves.

## Decision

**Setup script.** `pnpm cf:setup [--public-url URL] [--name NAME] [--database NAME] [--exact-limiter] [--key-file PATH]
[--skip-owner-link]` (root script, `scripts/cf-setup.ts`). It finds the D1 database by name or creates it (never a
second one), writes `apps/worker/wrangler.deploy.jsonc` (git-ignored: database id, `MB_PUBLIC_URL`, the two Cron
Triggers, a custom-domain route when the address is not `*.workers.dev`), deploys, stores `MB_MASTER_KEY` as a Worker
secret when the Worker has none, waits for `/healthz`, and makes the first-owner link. It is safe to run again: an
existing secret is never replaced, a saved key file is reused, an existing owner means no new link. The wrangler it runs
is the repository's own, started by Node without a shell (portable to Windows) behind an injectable runner, so tests
use a fake and never reach Cloudflare. `--exact-limiter` writes the fixed contract of the optional exact limiter
(P3-11): Durable Object class `CredentialLimiter`, binding `LIMITER`, migration tag `v1` with
`new_sqlite_classes: ["CredentialLimiter"]`; once present it is kept. This ADR does not implement the class.

**Master key backup.** The generated key is written to `apps/worker/.mb-master-key.env` (`MB_MASTER_KEY=v1:...`, mode
0600, created exclusively, git-ignored) before it is stored, and the script tells the owner to move it into a password
manager. The key is passed to wrangler on standard input only and is never printed. Losing it loses every stored
secret (cryptography inventory, section 2).

**First owner: a one-time bootstrap link.** The script makes a random code (32 bytes, base64url), stores only its
SHA-256 hash and an expiry one hour ahead in the `settings` row `bootstrap.code` (`{"hash","expiresAt"}`, written with
`wrangler d1 execute --remote`, the hash alone in the SQL) and prints `https://<public url>/admin/bootstrap#<code>`.
The code sits in the URL fragment, so no server, proxy or Referer ever receives it.
- `GET /admin/bootstrap` is one static page with its script and style inline under a per-request nonce:
  `Content-Security-Policy: default-src 'none'; script-src 'nonce-…'; style-src 'nonce-…'; connect-src 'self'; base-uri
  'none'; form-action 'none'; frame-ancestors 'none'`, no external resource, plus the usual headers (no-store, no
  referrer, nosniff, frame denial). It reads `location.hash`, clears it with `history.replaceState`, asks for a name and
  an email, posts to the API, and shows the admin token once with the `MB_ADMIN_URL` and `MB_ADMIN_TOKEN` lines. The
  Host and Origin checks apply as to every route but `/healthz`.
- `POST /admin/api/v1/bootstrap` takes `{code, name, email}` (JSON, strict). Name and email are validated first, so
  a bad field neither spends the code nor says whether it is good. The code is then consumed by one conditional
  `DELETE` (storage `bootstrap.consume`), which holds only while the hash matches, the code has not expired and no owner
  exists; the audit row `bootstrap.consume` is the first statement of the same batch and is written only when the
  delete applies, so of two concurrent uses at most one wins. Then the owner and a 30-day admin token are created as
  `bootstrapOwner` does (`owner.bootstrap`, `token.create`). Every refusal (wrong, malformed, used, expired, or an owner
  exists) is the same 401 `MB_UNAUTHENTICATED` (L-210), is counted toward the client address's authentication-failure
  limit and leaves a throttled `auth` audit row `bootstrap.refused`. If creating the owner fails after the code was
  spent the answer is a 500 that says the link is spent; run setup again for a new one.
- `mirakl-bridge admin init --remote --name N --email E` (with `MB_ADMIN_URL`) reads the code from standard input
  for machines without a browser; the code is never an argument.
- The daily cron deletes an expired code, or one left behind by an existing owner.
Accepted by the repository owner: the printed link carries a short-lived, single-use code, which is a secret on the
terminal for up to an hour. That is why the code is single-use, expires, is stored only as a hash and is cancelled by
running setup again. It is the one secret the script prints; the master key and tokens are never printed.
This amends ADR-0018's "Nothing else is served": `GET /admin/bootstrap` is also served.

**Scheduled jobs.** One Cron Trigger, `*/10 * * * *`: every run does one rotation step (no D1 query beyond boot unless
`MB_MASTER_KEY_PREVIOUS` is set), and the run in the first ten minutes of 03:00 UTC also does the audit and limit-row
purge, deletes expired sessions (ADR-0022) and deletes an expired bootstrap code; a run of any other cron string (an older daily cron, or a manual trigger given another cron) purges too. One trigger, not two
(amended during P3-12): the Workers Free plan allows 5 Cron Triggers per account, and the staging account ran out. Free plan limits that shaped the budget (Workers limits, checked 2026-12-15): 10 ms of CPU per Cron Trigger
invocation and 50 subrequests per invocation. D1 queries are held under 50 per invocation to stay inside the stricter
reading. A purge run is at most 20 queries (batches of 500, at most 10 per kind), plus 3 for expired sessions (batches of 500, at most 3), 2 for dead device and admin tokens (revoked or expired longer ago than the audit retention; batches of 500, at most 2; amended during P4-09), 2 for dead OAuth codes and tokens and unused DCR clients (one batch each, `oauth.purge`; amended during P5-01), 1 for ended pending writes (`pendingWrites.purge`, ADR-0024) and 1 for the bootstrap code: 29; a rotation step is `2n + 3`
queries for `n` credentials (`updateSealed` reads the row and then writes it under a guard; one read and one write of the
status; one list), with `n = 8`: 19 queries. Both together are 48, under the 50 limit.

**Rotation on the Worker.** While `MB_MASTER_KEY_PREVIOUS` is set, each step re-wraps up to 8 credentials still on an
older key version (`rotateCredentials` with `maxRows`; only the data key and `kv` change). Progress lives in the
`settings` row `rotation.status` (`RotationStatus` in `packages/auth/src/rotate.ts`: `state` running, complete or
attention; the cursor; counts; at most 50 unreadable credentials as id, label and error code), so a step in any isolate
resumes where the last stopped. Credentials that cannot be re-wrapped (a key version the Worker does not hold, a record
that does not open) are never skipped silently: they are listed in the status, logged by id and label (never a value),
and the audit row `key.rotate` of the finished pass has outcome `error` with `MB_KEY_UNREADABLE`. A pass that ends
with unreadable credentials waits an hour before scanning again, unless the set of known keys changes. The status is
shown to admins by `GET /admin/api/v1/key-rotation` (`{currentVersion, knownVersions, rotation}`) and
`mirakl-bridge admin key status`. The order of L-216 holds: put the new key in `MB_MASTER_KEY` and the old one in
`MB_MASTER_KEY_PREVIOUS` first (the Worker opens both), wait for `complete`, then remove the previous key.

**Migration from `serve`.** `mirakl-bridge admin export --out FILE [--skip-audit] [--force]` reads the SQLite file of
`MB_DATABASE` into a JSON bundle (`format: "mirakl-bridge-export"`, `version: 2` (1 before ADR-0023, which added `oauth_clients`), schema version, creation time, the
tables instances, users, credentials, workspaces, grants, tokens, audit and settings; never the limiter tables, the
setup code or the rotation status). `mirakl-bridge admin import-sql --in FILE --out FILE [--target-key-file F]
[--max-age-hours N] [--force]` re-wraps every credential's data key from the server's keys (`MB_MASTER_KEY`,
`MB_MASTER_KEY_PREVIOUS`) to the Worker's key (`MB_TARGET_MASTER_KEY` or the key file) with `rewrapBetween` and writes
SQL applied with `wrangler d1 execute <database> --remote --file`. Nothing is decrypted, so no plaintext secret is ever
in memory beyond a data key in transit, on disk or in either file. Both files are created with mode 0600, refuse to
overwrite without `--force` and are never printed. Ids are kept, so sealed secrets (whose associated data holds the
credential id, instance id and role) and device tokens (stored as hashes) stay valid: people change only the address.
A bundle is **stale**, and refused, when (1) its schema version differs from the code's `SCHEMA_VERSION`, at export
(the source must be migrated), at rendering, and in the SQL against the target's `schema_migrations`; (2) it is older
than 24 hours (adjustable 1 to 168), at rendering and in the SQL against D1's own clock; (3) the target already holds
users, instances, credentials, workspaces, grants or tokens (set up the Worker with `--skip-owner-link` first); or (4)
the source changed while it was being read (row counts, newest audit row, newest token use, compared before and after;
stop `serve` first). The SQL starts with one NOT NULL insert whose columns `schema_version_matches`, `target_is_empty`
and `export_is_fresh` name the guard that failed, and D1 runs a file as one transaction, so a refused or failed import
leaves the database untouched.

**Files, settings and names added.** Files: `apps/worker/wrangler.deploy.jsonc`, `apps/worker/.mb-master-key.env`
(both git-ignored). Settings rows: `bootstrap.code`, `rotation.status`. Environment: `MB_TARGET_MASTER_KEY` (the
`admin` commands only). Routes: `GET /admin/bootstrap`, `POST /admin/api/v1/bootstrap`, `GET /admin/api/v1/key-rotation`.
Admin CLI: `init --remote`, `export`, `import-sql`, `key status`. Audit actions: `bootstrap.consume`,
`bootstrap.refused`, `key.rotate` (now also written by the Worker).

## Consequences

The Worker's deploy path is one command and one link; the only secret the script prints is a single-use, one-hour code.
Rotation on the Free plan takes (credentials / 8) runs of ten minutes. A migration needs the old server stopped for the
length of the export and the import, by design. Tests: `scripts/test/cf-setup.test.ts` (fake wrangler),
`packages/http-app/test/bootstrap-link.test.ts` (also under workerd), `apps/worker/test/rotation.test.ts`,
`apps/worker/test/migration.test.ts` (round trip on D1), `apps/cli/test/migrate.test.ts` (round trip from a SQLite
file), `apps/cli/test/init-remote.test.ts`.
