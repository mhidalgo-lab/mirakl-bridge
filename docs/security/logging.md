# Logging and audit inventory

Every place the team server (`mirakl-bridge serve` and the `admin` commands) writes down what happened: what each sink
records, what is kept out of it and how, how long it lives, and who can read it. The local stdio mode has one sink, the
redacting logger on standard error (and an `info` line per tool call with names and counts only). The rule that governs
all of them is AGENTS.md rules 4, 5 and 6: **no secret, no upstream text and no argument value** goes into a log or an
audit row.

See also: [cryptography](cryptography.md), [data protection](data-protection.md), [threat model](../THREAT_MODEL.md).

## 1. The sinks

| Sink | Written by | Read by | Retention |
|---|---|---|---|
| Process log (JSON lines on standard error) | `createLogger` in `packages/core/src/logger.ts`, used by `serve`, the admin CLI and `http-app` | the host operator (journald, container log driver, file redirect) | decided by the host, not by the server |
| `audit` table of the database | `packages/http-app/src/audit.ts` (tool calls, auth and limit refusals), the admin API (`admin/api.ts` and storage mutations with `audit` options), `bootstrapOwner`, `key rotate` | owners and admins via `GET /admin/api/v1/audit` / `admin audit list` and the panel's audit viewer, CSV export and usage page (`/admin/audit`, `/admin/usage`); the host operator via the database | `MB_AUDIT_RETENTION_DAYS` (default 90, maximum 3650), purged at start and every six hours |
| Audit copy (JSON lines on standard error; only with `MB_AUDIT_LOG=true`, [ADR-0040](../adr/0040-audit-log-copy-and-integrity.md)) | the storage, for every audit row it stores, from any code path | whoever reads the process log, and the operator's log system | decided by that system |
| `tokens.last_used_at` | `storage.tokens.touch` (at most once a minute per token and process) | owners and admins (`token list`) | with the token row |
| `sessions` table | the panel's sign-in (`packages/http-app/src/panel`) | the person (their own), owners and admins (counts and times in Users) | until sign-out, expiry or the idle limit; purged with the audit purge (see 5) |
| `limit_windows`, `limit_leases`, `limit_backoff` tables | the limiter (`packages/storage/src/limits.ts`) | the host operator; never the API | expired rows are purged with the audit purge (see 5) |
| Command output (stdout and stderr of `admin` commands) | `apps/cli/src/admin/*` | whoever runs the command | the caller's terminal or CI log |
| Reverse proxy and load balancer logs | your proxy | your operations team | your policy |
| Workers Logs (the Worker only) | the same JSON lines; `observability` is on in `apps/worker/wrangler.jsonc` | whoever has access to the Cloudflare account | decided by Cloudflare's plan |
| Process crash output | Node.js | the host operator | the host's |

By default there is no telemetry and no outbound logging: nothing is sent anywhere. With `MB_OTEL=true` (ADR-0029)
stdio, `serve` and the Worker send traces, metrics and one log record per failed tool call to the collector the operator
names; how long it keeps them is that system's policy. They hold tool names, codes, counts and times only, never a value,
an id, a person, a host or any text, and the process log above is not forwarded. The full list is in the
[observability guide](../guide/observability.md).

## 2. The process log

**Format and channel.** One JSON object per line with `ts`, `level`, `msg` and fields, written with `console.error`
(standard error), because standard output is the protocol channel in stdio mode and the result channel of the admin CLI
(AGENTS.md rule 5). `MB_LOG_LEVEL` is `debug`, `info` (default), `warn` or `error`. The admin commands log only `warn` and
`error` unless `MB_LOG_LEVEL` is set (`adminLogger`).

**What `serve` logs, by line** (the message, its level, and every field it carries):

| Message | Level | Fields |
|---|---|---|
| `serving` | info | `listen`, `publicUrl`, `workspaces` (a count) |
| warnings at start: `MB_PUBLIC_URL is http…`, `MB_TEST_MODE is on…`, `MB_TEST_ENDPOINT is set…` | warn | none |
| `shutting down` | info | `signal` |
| `audit purge`, `audit purge failed` | info, error | `deleted`, `retentionDays`; the error (redacted) |
| `authenticated` (a valid device or OAuth access token used for something that calls no tool; once per token and 10 minutes, per process) | info | `userId`, `authId` (the token's row id), `workspace`, `requestId` |
| `request refused: the Host header…`, `…the Origin header…`, `…X-Forwarded-Proto: http…` (ADR-0038), `first-owner setup refused: missing or wrong CSRF token` | warn | `event` only: nothing of the request. At most one line a minute for each, per process; `suppressed` is how many were held back since the last one |
| `request refused: plain http while MB_PUBLIC_URL is https…` (the Worker, before it starts) | warn | `event`: nothing of the request. At most one line a minute per isolate; `suppressed` as above |
| `panel request refused: …`, `sign-out refused: …`, `consent refused: …`, `admin read refused: …`, `admin request refused: this token or its owner may not use the admin API` | warn | `event` (the audit action), `userId`, `authId` (admin API), `requestId`, the route's own pattern, and for a role refusal `role` and `required`. At most one a minute per person, event, admin token and (role refusals) route, per process; `suppressed` as above |
| `request refused` | info | `reason` (our own wording: malformed credentials or workspace name; no live token, enabled user and grant; inconsistent access row; missing or malformed pass-through key), `workspace` (the slug from the URL when it is a well-formed workspace name, else `(invalid)`), **`address` (the client's socket address, when the host provides one)**. At most one line a minute per reason and client address (one shared key when there is no address), per process; `suppressed` is how many were held back since the last one |
| `could not record a refusal`, `limit store unavailable`, `access lookup failed`, `could not record token use`, `audit write failed`, `shared limits unavailable: refusing the upstream request` | error, warn | the redacted error; `action` and `kind` for audit failures |
| `workspace cannot be served` | error | `workspace` (slug), `code` (our reason code) |
| `mcp handler error` | warn | `requestId`, the error's name and its redacted message, printable ASCII, at most 300 characters (it may quote the request) |
| `tool error` | warn | `requestId`, `tool`, `ms`, `code`, the redacted error (our own message) |
| `tool ok` | debug | `requestId`, `tool`, `ms`, `requests` |
| `admin request` | info | `requestId`, `userId`, `authId` (the token's row id, never the token), `action` (`token.create`, or `GET /users`), `status` |
| `admin request refused` | info | `requestId`, `userId` and `authId` when the caller was identified, `action`, `status`, `code` |
| `admin request failed`, `admin refusal could not be audited`, `unhandled error` | error, warn | `requestId`, the error name or the redacted error |

Never in the process log: an authorization header, a device or admin token, a token hash, a Mirakl key, a master key, a
tool argument value, an order, product, shop or customer value, an upstream error text. Server errors are logged with
their name and redacted message only (no stack traces: `redactValue` reduces an `Error` to `{ name, message }`).

**Redaction** (`packages/core/src/redact.ts`, `secret.ts`):

1. **`Secret`** wraps every credential value from the moment it is read. `toString()`, `toJSON()` and Node's
   `util.inspect` all give `[REDACTED]`; the only way to the value is `reveal()`, called where it goes on the wire
   (`hint()` shows the last four characters of a value of 12 or more characters, never more).
2. **The logger always redacts.** Both the message and every field pass through `redact`/`redactValue` before they are
   serialised; there is no unredacted path. Rules: `Bearer <8+ characters>`; `name=value` or `name: value` where the name
   ends in `api key`, `private key`, `password`, `secret`, `token`, `credential(s)`, `signature` or `cookie`; JSON web
   tokens; PEM private key blocks; passwords in URLs. In structured fields, any **key** that looks like `api_key`,
   `password`, `secret`, `token`, `authorization`, `signature` or `cookie` has its whole value replaced, depth is
   limited to 8 and arrays to 50 items. Every pattern is linear-time, so hostile upstream text cannot stall it.
3. **Argument names, not values.** Tool calls are recorded as the sorted names of the arguments the caller gave
   (`argumentNames` in `packages/core/src/server.ts`; a name that is not declared by the tool shows as `(unknown)`).
   Values never leave the handler. The registry refuses tools with secret-like argument names (AGENTS.md rule 4), so no
   tool takes a secret as an argument in the first place.
4. **The pass-through key** is wrapped in `PassThroughSecret` (no hint at all), removed from the headers before the MCP
   SDK sees the request, and appears in no log field, audit column or error. The test `passthrough.test.ts` ("never logs,
   audits or echoes the key, even when the instance refuses it") checks this.
5. **Errors are ours.** Messages that reach the log or the client are written by us (`MbError`, `ApiError`,
   `ResolveError`, `KeyError`) and name fields and settings, never values (AGENTS.md rule 6). Unexpected exceptions are
   logged by name only in the admin frame, and by redacted message elsewhere.

**Limits of redaction.** It is a backstop. The patterns recognise secrets by shape or by the name they sit under; a bare
token pasted into free text with no `Bearer` or `token=` before it would not be recognised. The primary protection is
that tokens and keys are never passed to a logging call in the first place; `auth.test.ts`, `audit.test.ts`,
`passthrough.test.ts`, `admin-credentials.test.ts` ("never lets a secret reach a response, an audit row, a record view or
a log line") and `smoke:serve` (which scans every output of a full run for the master key, the Mirakl key and both
token kinds) hold that line.

**The audit copy.** With `MB_AUDIT_LOG=true` each stored row is also a line `{"level":"info","msg":"audit",…}` with the
columns below (`token_id` as `authId`, no `seq`), written by a logger of its own, so `MB_LOG_LEVEL` does not drop it.

## 3. The audit log

One row per event, in the `audit` table (`packages/storage/src/migrations.ts`):

| Column | Content |
|---|---|
| `seq` | monotonic integer, the paging key |
| `at` | epoch milliseconds |
| `kind` | `tool` (a tool call), `admin` (a change or refused change through the admin API or CLI), `auth` (a refused sign-in, a refused request over a limit) |
| `action` | the tool name (`search_orders`), a prompt request or argument completion (`prompts.get.<prompt>`, `completion.complete.<prompt>`; kind `tool`, `arg_names` holds the argument names, never a typed value), the admin action (`grant.create`, `token.revoke`, `credential.replace-secret`, `audit.purge`, `audit.export`, `key.rotate`, `config.export`, `config.export-secrets`, `config.import` (with one row per record an import creates or changes, without a user id), `owner.bootstrap`, `cli.local-session`, `signin.ok`, `signout`, `identity.bind`, `setup.redeem` …), or the auth event (`token.refused`, `rate.refused`, `signin.refused`, `setup.refused`) |
| `outcome` | `ok`, `error`, or `refused` (our own limits and grants refused it: `MB_RATE_LIMITED`, `MB_SHOP_NOT_GRANTED`, a refused admin mutation) |
| `user_id`, `token_id`, `workspace_id` | who, with which token, in which workspace (ids, not names) |
| `target_id` | admin actions: the id of the record touched |
| `arg_names` | tool calls: the sorted names of the arguments given (JSON list) |
| `error_code` | the `MB_*` code, when there is one |
| `upstream_requests`, `duration_ms` | how many Mirakl requests the call made and how long it took |
| `request_id` | the id also in the process log, to join the two |
| `pass_through` | 1 when the call used the caller's own key |

**What it never holds:** an argument value, a response or any part of one, an upstream string, a key, a token, a token
hash, the master key, a client address, a customer name. What an assistant asked about is therefore not recoverable from
the audit log (only which tool, which arguments by name, and how big the effort was); this is deliberate (data
minimisation), and it is also what limits the log's usefulness for investigating a leak of specific records.

**Which events are recorded:**

- Every tool call that reaches the handler, written after it finishes, with outcome `ok` or `error`/`refused`. A failed
  audit write is logged and **never changes** what the caller receives (the call has already happened).
- Every `prompts/get` and every argument completion (`completion/complete`) of a prompt, the same way (action
  `prompts.get.<prompt>` or `completion.complete.<prompt>`, no upstream requests), and one for a prompt the caller is not
  offered (`refused`, `MB_TOOL_DISABLED`; a name that is not a well-formed prompt id is recorded as `(unknown)`).
- A refused sign-in on the MCP route (`auth` / `token.refused`, error code `MB_UNAUTHENTICATED`). To keep a flood from
  filling the table, rows are written only while the address is under the failure limit; with the token's identity when the
  token was found but unusable. The reason is **not** in the row (it would let anyone reading the log learn what was
  wrong with a token; it is in the process log for the operator).
- A request refused over a per-device or per-person limit (`auth` / `rate.refused`), at most one row per token per minute.
- A tool call refused over a quota (`tool`, outcome `refused`, `MB_QUOTA_EXCEEDED`, ADR-0028), at most one row per grant
  per minute. Changes of quota settings are `workspace.quotas` and `grant.quotas`.
- Tasks (`MB_TASKS`, ADR-0030): `tasks.create.<tool>` (argument names only), the tool call's own row when its work ends,
  `tasks.cancel.<tool>`, and `tasks.lost.<tool>` when a task of a dead process is found. No row per poll. The process log
  has task ids, never arguments or results.
- Refusals are throttled so that a flood cannot fill the table, and the throttle never depends on a shared address:
  when no client address is known (behind a proxy with no `MB_TRUSTED_PROXIES`, where every connection is the proxy's
  loopback or private address, or a missing or malformed `X-Forwarded-For` from a trusted proxy), the server does not
  block on it and writes refusal rows at a limited rate only, so one bad client
  neither locks anyone out nor floods the audit log.
- Every admin mutation, **in the same database transaction as the change** (`MutationOptions.audit`): if the audit row
  cannot be written, the change is not made. A refused admin mutation (4xx other than 429) is written afterwards on a best
  effort basis (`outcome: refused`, with the error code).
- `owner.bootstrap` and the first `token.create` (`admin init`), `key.rotate`, every local CLI session (`cli.local-session`)
  and the audit purge itself (written before it deletes, dated now, so it is never among the rows it removes).
- Every CSV export of the audit from the panel (`audit.export`, kind `admin`, with the person's id; the filters are not
  recorded). It is written before the first row is sent: if it cannot be written, there is no file.

- Panel sign-in and sessions (kind `auth`): `signin.ok` (with the person and the provider; the same moment updates the
  identity's last sign-in), `signin.refused` (no person, provider or email in the row; throttled like other refusals),
  `signout` and `setup.redeem` (the first owner made with a code). Panel changes use the admin kind and the same
  one-transaction rule: `identity.bind`, `identity.unbind`, `session.revoke`, `session.revoke-all`, `personal-key.set`, `personal-key.delete`
  and every `instance.*`, `credential.*`, `workspace.*`, `grant.*`, `user.*` and `token.*` action of the admin API.
  A refused panel change (a role or switch the person may not touch, a device token for someone else) is a `refused` row.
  Rows hold ids, provider names and codes only: never an email from a refused sign-in, a setup code, a cookie or any
  answer from a provider.

- OAuth for MCP clients (ADR-0023, [guide](../guide/oauth.md)). Kind `auth`: `oauth.consent` (a person approved an app:
  the person, the workspace, the device made), `oauth.deny`, `oauth.code` (a code was exchanged), `oauth.replay` (a
  rotated refresh token was used again; the device was revoked), `oauth.revoke` (a token was revoked through the
  endpoint), `oauth.register` (a self-registered app was made) and `oauth.refused`. `oauth.refused` is throttled: each
  refusal kind leaves at most one row per client-address bucket and minute, and the row names the kind, not the address.
  Kind `admin`: `oauth.client.disable`, `oauth.client.enable` (target: the app's row id) and `oauth.dcr.set`, written
  with the change in one transaction like every admin action. Rows hold ids, app row ids and our own codes only: never a
  token, a code, a verifier, a client secret, a redirect address or a fetched document. The panel's Connected apps screen
  counts the `oauth.refused` rows of the last 24 hours by kind.

- Refusals of a known person (P9-13), each at most one row a minute per person and action (held by a shared limit, so
  across processes too):
  - `role.refused` (kind `auth`): the panel refused the person's role;
  - `csrf.refused` (kind `auth`): a panel form, sign-out or the OAuth consent came without the session's CSRF token;
  - `admin.access.refused` (kind `auth`, with the token id): a real admin token that is expired or revoked, or whose owner
    is disabled or no longer an admin. The answer is the same 401 as for an unknown token, whose own row
    (`admin.token.refused`) is written too;
  - `<resource>.read` (kind `admin`, `MB_FORBIDDEN`): an admin API read the role does not allow. No read is owner-only
    today, so none is written yet. Refused changes have their own row, as above.
- `oauth.refresh` (kind `auth`, `ok`): a refresh token was rotated. At most one row per device and hour, so that a client
  rotating in a loop cannot fill the table: the row says the device was refreshing, not how often.

**Unauthenticated refusals** (`Host`, `Origin`, reported plain http, the first-owner form) write a log line and no row:
there is nobody to name, and a row would let anyone fill the database.

**Not recorded:** reads of the admin API and of panel pages (who listed users, who read the audit log), `/healthz`. A failed
admin-API sign-in leaves an `auth` / `admin.token.refused` row, at most one a minute per client address.

**Retention and purge.** `MB_AUDIT_RETENTION_DAYS` (default 90, 1 to 3650). `serve` deletes older rows at start and every
six hours, in batches of 1,000 (`purgeAudit`); `admin audit purge [--before ISO-date]` does it by hand (owners only). The
The same run deletes expired and idle `sessions` rows and revoked or expired `tokens` rows older than the retention (and,
on the Worker, the daily scheduled run does it in bounded steps). The
database is the only copy unless `MB_AUDIT_LOG` is on; rows are not archived. Export (`admin audit list --json`) what you must keep longer, and
delete it again when your own retention ends.

**Integrity.** The log is a table, not a signed or chained log. This is an accepted risk
([ADR-0040](../adr/0040-audit-log-copy-and-integrity.md)); `MB_AUDIT_LOG` keeps a second copy off the database. Anyone with write access to the database file (the host
operator) can alter or delete rows, and an owner can purge them through the API (the purge row survives). It records what
the *server* did, for operations and accountability among the team; it is not evidence against a determined host
operator (see the threat model, T18). Durability: SQLite runs in WAL mode with `synchronous=NORMAL`, so an operating
system crash or power loss can lose the last few committed transactions (an audit row among them) without corrupting the
file; a process crash cannot.

**Who can read it.** `GET /admin/api/v1/audit` is open to **admins and owners** (filters: workspace, user, since; keyset
paged). Members cannot. The rows do not contain secrets, but they do show who used which workspace when; treat that as
personal data of the team (see [data protection](data-protection.md)).

**The panel's views (P4-05).** Admins and owners also read the audit at `/admin/audit` (filters: kind, action, outcome,
person, workspace, error code and a time range, default the last seven days; keyset paged), export it at
`POST /admin/audit.csv` and read per-workspace, per-tool and per-person tool-call totals at `/admin/usage` (24 hours,
7 or 30 days). They show only the columns above (ids resolved to the names of our own users and workspaces; argument
names, never values) and nothing upstream. The export is a POST with the session's CSRF token, not a GET, because it
writes an audit row and reads many rows, which a link on another site must not be able to trigger. The file holds
at most 50,000 rows, neutralises spreadsheet formulas (a cell starting with `=`, `+`, `-`, `@`, tab or carriage return
gets a leading `'`) and ends with a `#` comment line when it stopped early. **Cost bound:** every search is a time
range read from the `audit_at` index, and one call examines at most 2,000 index entries whatever the filters (a rare
filter becomes several cheap pages, each saying so); one usage pass reads the newest 10,000 entries of the period at
most. On D1's free plan that is a few thousand rows read per page view, against 5 million a day.

## 4. Client addresses

The server learns a client's address from the socket, and from `X-Forwarded-For` only when the socket is a proxy
listed in `MB_TRUSTED_PROXIES` (`apps/cli/src/serve/client-address.ts`); the Worker uses `CF-Connecting-IP`. Behind a
proxy that is not listed, this is the proxy's address (see the guide's
[TLS section](../guide/self-hosting.md#11-tls-and-reverse-proxy)).

Where an address goes:

- **The process log**: in the `request refused` line (`address`), at `info` level, for refused MCP requests (throttled, see 2). It is
  not redacted (an address is not a secret). The log line is the operator's means to find who is guessing tokens;
  retention is the host's. If your policy treats IP addresses as personal data, route and rotate the process log
  accordingly, or run with `MB_LOG_LEVEL=warn` (the line is `info`, so it disappears).
- **The limiter tables**: as part of the key `af:<address>` in `limit_windows` and `limit_backoff`, counting failed
  authentications (see 5).
- **Not** in the audit log, not in any API response, not in any record.

The public tool catalogue (`MB_PUBLIC_CATALOGUE`, ADR-0032) writes no audit row, no limit row and no request log line;
it counts client addresses in memory for one minute.

## 5. Shared-limit tables

`limit_windows` (fixed-window counters), `limit_leases` (concurrency leases, which expire and are removed on the next
acquire for the same key) and `limit_backoff` (pauses) are keyed by strings that include identifiers: `d:<token id>`,
`u:<user id>`, `a:<admin token id>`, `aaf:<client address bucket>` (failed admin and panel sign-ins), `ra:<token id>`, `af:<client address>`, `sev:<action>:<user id>:<admin token id>:<route pattern>` (one refusal row a minute), `rf:<device token id>` (one refresh row an hour), the OAuth namespaces (`<namespace>:<32 hex characters>`, an HMAC of the address, session, app or host: no address or id is readable from them), `cc:<credential id>`,
`op:<credential id>:<operation code>`, `bo:<credential id>`, and for pass-through `pt:<workspace id>:<user id>`
inside the credential part. **Expired rows are purged** with the audit purge (at start and every six hours): windows and pauses that ended
before the purge disappear, so addresses and user ids do not outlive their limit window. Pass-through keys are
`pt:<workspace id>:<user id>`: limits count per person and nothing derived from the caller's Mirakl key is stored.
No address is recorded for a shared loopback or private address when `MB_TRUSTED_PROXIES` is empty. To clear the tables
by hand (while the server is stopped): `DELETE FROM limit_windows; DELETE FROM limit_backoff; DELETE FROM limit_leases;`
with the `sqlite3` tool. They hold no other data and are rebuilt on demand.

## 6. Command output

- `admin init`, `admin token create` and `admin key generate` print a secret (a token, a master key) on **standard output**,
  once. Everything else the commands say (progress, prompts, warnings, the reminder to keep a key safe) goes to standard
  error, so `$(…)` and `--token-only` capture only the secret. A secret on a terminal can end up in scrollback, shell
  history (if typed as an argument: nothing in this tool takes a secret as an argument), CI logs or a screen recording:
  capture it into a variable or a secret manager, as the guide does.
- Mirakl keys are read from standard input (hidden on a terminal) or from a named environment variable
  (`--secret-env NAME`), never from an argument (`apps/cli/src/admin/secret.ts`; the test `admin-remote.test.ts` refuses
  secret-looking flags). The key never appears in the command's output; `credential show` prints the last four characters.
- `check:guide` and `smoke:serve` scan their own outputs for every secret they handle.

## 7. What is outside the server's control

- **Proxy and platform logs.** A reverse proxy normally logs the request path (`/w/<workspace>/mcp`, which names the
  workspace), the client address, the status and the user agent. **Make sure it does not log the `Authorization` header
  or the `X-Mirakl-Authorization` header** (most do not by default; debug modes and some tracing integrations do).
- **Core dumps and process listings.** `MB_MASTER_KEY` and any `--secret-env` variable are in the process environment.
  Restrict who can read `/proc/<pid>/environ`, disable core dumps for the service, and do not put the master key in a
  service-unit file that is world-readable.
- **The assistant side.** What a person asks, and what the server answers, is in their client and their model provider's
  systems, under their terms. The server cannot log, purge or retract it.
