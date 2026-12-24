# Data protection inventory

What the team server (`mirakl-bridge serve`) stores, what only passes through, who can read each thing, how long it is
kept and how it is removed. This is a description of the software's behaviour for the person who runs it and who has to
answer for it (a data controller or their data-protection lead); it is not legal advice, and whether your use is lawful
depends on your own purposes, agreements and jurisdiction.

The server only reads from Mirakl unless the experimental writes are switched on, and keeps **no copy of Mirakl data**
beyond two short-lived records: a task result (`MB_TASKS`, sealed) and a write waiting for approval (not sealed, at most until it ends or the next purge). Its
database otherwise holds configuration, who may use what, and a record of use. The protection each thing needs is in
[section 10](#10-protection-levels).

See also: [cryptography](cryptography.md), [logging](logging.md), [threat model](../THREAT_MODEL.md),
[ADR-0013](../adr/0013-customer-data-opt-in.md), [ADR-0017](../adr/0017-phase-6-groups-and-accounting.md).

## 1. Roles used below

| Reader | Who | How they read |
|---|---|---|
| **Owner** | a user with role `owner` | admin API and CLI with an admin token; everything below except sealed secrets in clear |
| **Admin** | a user with role `admin` | the same API, with fewer write rights (no instances, credentials, admins, owners, audit purge); **can read** users, instances, credential metadata, workspaces, grants, token metadata and the audit log |
| **Member** | a user with role `member` | only the MCP endpoint of workspaces they have a grant on; no admin API |
| **Host operator** | whoever controls the machine, the container, the database file and the environment | direct file access; holds the master key; can read **everything**, including every sealed secret (they have the key) |
| **Backup holder** | whoever can read a database backup | everything except sealed secrets, which need the master key as well |

Nobody can read a stored Mirakl secret through the API or the CLI: `credential show` and the admin API return the last four
characters (`hint`) and the validation result, never the value (`credentialView` in `packages/http-app/src/admin/views.ts`
drops `sealed`; `tokenView` drops `hash`).

## 2. What is stored, table by table

The schema is `packages/storage/src/migrations.ts`. Times are epoch milliseconds. "Personal data" means data about an
identifiable person.

### `users` (the team)

| Field | Content | Sensitivity | Readers |
|---|---|---|---|
| `id` | random id | low | owners, admins |
| `name` | display name typed by an admin | **personal data** | owners, admins |
| `email` | lower-cased, unique | **personal data** | owners, admins |
| `role` | `owner`, `admin`, `member` | low | owners, admins |
| `created_at`, `disabled_at` | times | low | owners, admins |

Kept until removed. **A user is never deleted**: they are *disabled* (all their tokens stop working at once, they cannot
sign in, their sessions end, they stay listed) or *erased* (name and email replaced by placeholders). See 7 for erasure.

### `identities` (who is bound to which sign-in)

| Field | Content | Sensitivity | Readers |
|---|---|---|---|
| `user_id`, `provider` | the person; `google`, `github`, `oidc` or `cf-access` | low | owners, admins (the panel shows the provider and email, not the subject) |
| `subject` | the provider's opaque id for the person; for generic OIDC and Cloudflare Access prefixed with the issuer or team (`<issuer>\|<sub>`) | **personal data** (an identifier) | the host operator, backup holders |
| `email` | the verified email the provider gave at the last sign-in | **personal data** | owners, admins |
| `created_at`, `last_sign_in_at` | when bound; the last successful sign-in | activity data | owners, admins |

At most one row per person. Deleted by *unbind* and by erasing the person, and included in an export bundle (ADR-0021).
Provider answers (tokens, profile fields beyond the verified email and a display name) are never stored.

### `sessions` (browser sign-ins)

| Field | Content | Sensitivity | Readers |
|---|---|---|---|
| `id`, `user_id`, `identity_id`, `provider` | the session, the person, how they signed in | low | the person (My sessions: provider and times), owners, admins |
| `secret_hash` | SHA-256 of the cookie's secret (never the secret) | proof of a live cookie | the host operator, backup holders |
| `created_at`, `authenticated_at`, `last_seen_at`, `expires_at` | lifecycle; `last_seen_at` is written at most once a minute | activity data | as above |

At most 20 per person (the oldest ends). Deleted when the person signs out, is disabled, demoted, unbound or erased, and
by the purge once expired or idle (`MB_SESSION_MAX_HOURS`, `MB_SESSION_IDLE_MINUTES`), which runs with the audit purge.
Sessions are never exported and never in an export bundle.

### `instances`

| Field | Content | Sensitivity | Readers |
|---|---|---|---|
| `name`, `api_base`, `token_url`, `created_at` | label, normalised Mirakl API address, OAuth authentication server | low (the address of a marketplace) | owners, admins |

Deleted with `instance remove` (refused while a credential or workspace uses it).

### `credentials`

| Field | Content | Sensitivity | Readers |
|---|---|---|---|
| `sealed` | the Mirakl API key, token or OAuth client secret, **encrypted** (AES-256-GCM, envelope) | **secret** | nobody through the API; the host operator with the master key |
| `hint` | last four characters of the secret | low (reduces a guess of a 12+ character secret by nothing useful) | owners, admins |
| `client_id` | OAuth client id | low, **not encrypted** | owners, admins |
| `name`, `role`, `auth_kind`, `shop_id`, `instance_id` | labels and what kind of credential | low | owners, admins |
| `validation` | last probe result: status, detected role, shop id, an `MB_*` code, time | low (a shop id is business data) | owners, admins |
| `kv` | master key version of the sealed record | low | host operator |

A credential with `user_id` set is a person's **own key** for a `personal` workspace (bring your own key): sealed the same
way, never shown (hint only), readable by nobody through the API; the metadata is visible to owners, admins and the
person. It is deleted with the person's grant, the workspace, the person's erasure, or by the person (My keys) or an admin.

Deleted with `credential remove` (refused while a workspace uses it); replaced with `credential rotate-secret` (the old
ciphertext is overwritten in the row, but see backups, 5).

### `workspaces`

| Field | Content | Sensitivity | Readers |
|---|---|---|---|
| `slug`, `name`, `mode`, `role`, `locale`, `instance_id`, `credential_id` | what people connect to | low | owners, admins (the slug is also in the URL clients use) |
| `groups` | tool groups it allows | low | owners, admins |
| **`customer_data`** | 0/1: the workspace permits customer personal data to reach assistants | decides **whether personal data of the marketplace's customers is processed** | owners, admins (only an owner can switch it on) |
| **`accounting`** | 0/1: accounting documents (invoices, credit notes) may be offered | commercial | owners, admins |

Deleted with `workspace remove`, which also deletes its grants and revokes its device tokens in the same step.

### `grants`

| Field | Content | Sensitivity | Readers |
|---|---|---|---|
| `workspace_id`, `user_id` | who may use what | access control data; reveals who works on which marketplace | owners, admins |
| `groups`, **`customer_data`**, `accounting` | the grant's share of the workspace; a switch is effective only when workspace and grant both allow it | as above | owners, admins |
| `shop_ids` | operator workspaces: the shops the person may see; absent means every shop | business data (shop ids) | owners, admins |

| `quotas` (also on `workspaces`) | daily and monthly quotas (ADR-0028), when set | numbers | owners, admins |

Deleted with `grant remove`.

### `quota_usage`

For grants with a quota only: grant id, UTC day, number of tool calls and of Mirakl requests. A record of how much a
person used, per day. Readers: owners and admins (`admin workspace usage`, the panel). Deleted by the purge once their
month is over; not exported.

### `tasks` (only with `MB_TASKS`)

Experimental MCP Tasks ([ADR-0030](../adr/0030-mcp-tasks.md)): person, token, grant and workspace ids, tool name,
status, times, and the finished tool result **sealed with the master key**. A result holds marketplace data (offers,
shop names, order ids, and whatever personal data the connection may see). Readers: only the person, with the same token.
Kept 15 minutes from creation, then deleted (at the next task, every minute while `serve` runs, also with `MB_TASKS`
turned off, and by the purge); a stopped server deletes nothing until it starts again, so rows can outlive the 15 minutes
by as long as it is down. Erasing a person or deleting a workspace deletes their rows at once. Not exported. Backups
taken meanwhile hold the sealed result.

### `pending_writes` (only with writes on)

A change a person has to decide on ([ADR-0024](../adr/0024-opt-in-writes.md)): person, token, grant and workspace ids, the
tool, a summary, the preview (values before and after, the reply text of `reply_to_thread`, the thread's topic and
participants, order line titles, shop names), the exact request to send, the ids it targets, status, outcome and times. **Stored as plain text.** It
can hold personal data of customers where customer data is on, or whatever a person typed into a reply. Readers: the
person, on the approval page; the host operator and backup holders through the file. Not exported.

The text (summary, preview, notes, confirmations and request) is kept until the write ends or expires. Revoking the
token, removing the grant or workspace or disabling the person stops it being sent but does not remove the text earlier.
An approval lasts 10 minutes. Declining it, or recording the outcome of sending it (ok, refused by Mirakl or unknown),
removes the text in the same statement. A write that only expired is cleared by the next purge: with `serve`, at start
and every six hours, so up to 6 hours 10 minutes after it was proposed; on the Worker, in the daily run, so up to 24
hours 10 minutes (longer only if the purge does not run). The row itself (ids, tool, operation, fingerprint, targets,
status) is deleted 24 hours after it ended or expired, plus up to one purge interval. SQLite and D1 may keep removed
bytes in free pages, their journals and backups. Erasing a person deletes their rows in the same transaction or batch as
the rest; one being sent at that moment keeps the row without its text until the purge.

### `tokens`

| Field | Content | Sensitivity | Readers |
|---|---|---|---|
| `hash` | SHA-256 of the token (never the token) | low on its own; with a token, proof of it | the host operator, backup holders (never the API) |
| `kind`, `user_id`, `workspace_id`, `name` | device or admin; whose; for which workspace; a label ("laptop") | low; the label may describe a person's device | owners, admins |
| `created_at`, `expires_at`, `revoked_at`, `last_used_at` | lifecycle, and the last use (updated at most once a minute) | activity data about a person | owners, admins |

Revoked and expired tokens stay as history for `MB_AUDIT_RETENTION_DAYS` after they were revoked or expired, then the
purge deletes the rows (deleting a workspace keeps its tokens revoked until then, on purpose). A device token made for
a person on a `personal` workspace runs on that person's own key, so only that person can make it.

A device made by an OAuth consent is the same row with the new column `oauth_client_id` (the app it belongs to); its
name is the app's name, and its `hash` is the hash of random bytes nobody holds. See the next three tables.

### `oauth_clients` (apps that connect with OAuth)

| Field | Content | Sensitivity | Readers |
|---|---|---|---|
| `client_id`, `kind` | the address of the app's description (`cimd`) or a generated `dcr_…` id | low; not a secret | owners, admins (Connected apps), the person (their devices) |
| `name`, `redirect_uris` | what the app said about itself, validated: a name and up to 10 return addresses | low; text written by a third party, shown only escaped and cut | as above (hosts only) |
| `auth_method`, `secret_hash` | how the app authenticates; the SHA-256 of a self-registered app's secret (never the secret) | proof of a secret | the host operator, backup holders |
| `fetched_at`, `stale_at`, `created_at`, `last_used_at`, `disabled_at` | lifecycle | activity data about an app, not a person | owners, admins |

No logo, icon or other URL of an app's document is stored or fetched. Addresses of apps are not personal data, but the
rows show which software the team uses. Self-registered apps that no person approved are deleted after 24 hours; the
other rows stay until the database is changed by hand (an app can be disabled, not deleted).

### `oauth_codes`, `oauth_tokens` (OAuth credentials)

| Field | Content | Sensitivity | Readers |
|---|---|---|---|
| `hash` | SHA-256 of an authorization code, access token or refresh token (never the value) | low alone; with the token, proof of it | the host operator, backup holders (never the API) |
| `device_id`, `client_row_id` | the device (so the person and workspace) and the app | links a credential to a person | as above |
| `redirect_uri`, `resource`, `code_challenge` (codes) | what the code was issued for; the PKCE challenge | low | as above |
| `kind`, `created_at`, `expires_at`, `rotated_at` | lifecycle | activity data | as above |
| `grace_sealed`, `grace_until` | for 30 seconds after a refresh, the new token pair sealed under a key derived from the master key | the pair, encrypted | as above; useless without the master key |

Codes live 5 minutes, access tokens 1 hour and refresh tokens 30 days. Expired rows, used codes, rotated refresh tokens
and the tokens of revoked devices are deleted by the purge once they are older than `MB_AUDIT_RETENTION_DAYS` (a replay
of an old refresh token is still recognised until then), at start and every six hours, and by the Worker's daily run.
Revoking a device, disabling the person or deleting the grant or workspace ends the tokens at once and leaves the rows to
the purge. Erasing a person revokes their devices, which ends their OAuth tokens. **Never exported:** the export
bundle (ADR-0021) carries `oauth_clients` and the device rows in `tokens`, not codes or tokens, so after a move apps
refresh, fail and ask the person to approve again.

### `audit`

See [logging](logging.md) for the columns. In data-protection terms: **user id, token id, workspace id, the tool name, the
names of the arguments given, the outcome, counts and times**. It identifies *who used which tool when*, so it is
personal data about the team (and a record of work patterns); it holds no customer data, no marketplace data, no argument
values and no client address. Readers: owners and admins. Kept `MB_AUDIT_RETENTION_DAYS` (default 90 days), then deleted
automatically; owners can purge earlier.

### `limit_windows`, `limit_leases`, `limit_backoff`

Counters and pauses for rate limiting. Their `key` column holds token ids, user ids, credential ids, operation codes,
**client addresses** (`af:<address>`, written for every failed sign-in; none for a shared loopback or private address, see
`MB_TRUSTED_PROXIES`; the counters of the unauthenticated OAuth endpoints hold a keyed hash of the address instead,
`<namespace>:<32 hex characters of an HMAC>`, so they hold no address) and, for pass-through workspaces, `pt:<workspace id>:<user id>` (limits are per person, so no part
of the caller's Mirakl key, not even a fingerprint, is in a key). Readers: the host operator and backup holders only (no
API exposes them). **Retention: expired rows are purged** together with the audit purge (at start and every six hours),
so addresses and user ids do not persist beyond their limit window. Erasing a person also removes their per-person
counters (`u:`, `pt:`). To clear the tables by hand while the server is stopped, see
[logging, section 5](logging.md#5-shared-limit-tables); they hold nothing else.

### `settings`, `schema_migrations`

`settings` is a key-value table; it holds the first-owner setup code as a SHA-256 hash with an expiry, until it is used,
expires or is replaced. `schema_migrations` lists the
applied schema versions and times.

## 3. What passes through and is not stored

| Data | Path | Stored? |
|---|---|---|
| **Mirakl responses** (orders, offers, shops, imports, threads, reference data, accounting documents) | Mirakl → server memory → the assistant, inside the `<untrusted-data>` envelope and `structuredContent` | **No**, with two opt-in exceptions: the preview of a write waiting for approval (`pending_writes`, section 2), and with `MB_TASKS=true` the result of a call run as a task rests sealed in the `tasks` table for 15 minutes (section 2), personal data included where it is allowed. Otherwise not in the database, and never in the audit log or the process log. Held in memory for the length of one request; a small in-memory cache holds completed *reference* answers (shop names, reference data, OAuth access tokens) for minutes, keyed by credential, and is lost at restart. With `MB_CACHE=true` (off by default, ADR-0025) the catalog model and the shop list (without bank, billing or contact details) are held the same way for 2 to 10 minutes; on a Worker behind a custom domain, reference data and the catalog model (never shop data, and nothing from a pass-through workspace) are also put in the Cloudflare location's Cache API for at most 10 minutes, under a digest. |
| **Tool arguments** | assistant → server → Mirakl | **No.** Only their *names* are audited. (Values such as an order id or a shop name are sent to Mirakl in the request and pass through the proxy; they appear in no server record.) |
| **Customer personal data** (names, addresses, phone numbers, the notification email, customer-written messages and return descriptions) | as above | **No** (a sealed task result excepted, as above), and only **processed at all** when **both** the workspace (`customer_data`) **and** the person's grant (`customer_data`) allow it (ADR-0013). When either is off, the fields are replaced by a notice before the answer leaves the server. |
| **Accounting documents** (invoices and credit notes: amounts, shop billing identity, payment state) | as above | **No**, and only offered when the connection, workspace **and** grant all allow it (ADR-0017). Documents cannot be downloaded. |
| **The caller's Mirakl key** (pass-through workspaces) | `X-Mirakl-Authorization` header → used for one request → discarded | **No.** Limits count per person (2). Only with `MB_CACHE=true` is a digest that includes it kept, in memory, as part of the key of cached reference answers, for at most 10 minutes. |
| **Device and admin tokens** | shown once, held by the person | Only the hash is stored. |
| **OAuth codes, access and refresh tokens, client secrets** | sent to the app that asked; shown once | Only the hash is stored. The new pair is also held encrypted for 30 seconds after a refresh. |
| **Client metadata documents** | fetched from the app's address for a signed-in person's authorization | Only the validated name and return addresses are kept; the document, its logo and other fields are discarded. |
| **The consent form** | sealed in a hidden field of the page, ten minutes | **No.** The server stores nothing for a request nobody answers. |
| **The master key** | environment | Never in the database. |

A customer-data or accounting answer **leaves the server**: it goes to the person's assistant, and from there to the
provider of the model the assistant uses, under that provider's terms. The server cannot see or limit what happens to it
afterwards. This is why the switches are off by default, why both layers must agree, and why the audit log records only
that a tool was called. Before turning `customer_data` on, decide: which people need it (grant it to them only), whether
your agreements with the assistant provider allow it, whether your privacy notice covers it, and whether a data-protection
impact assessment is needed. The customer-data tools are `get_order`, `search_orders` and, for customer-written text,
`list_threads`, `get_thread` and `list_returns`; the reference for what is hidden is ADR-0013.

## 4. Where each kind of personal data lives

| Person | Data about them held by the server | Where |
|---|---|---|
| Team members (users) | name, email, role, grants, tokens (label, lifecycle), the apps they approved with OAuth (as devices, with the hashes of their tokens), the bound sign-in identity (provider, subject, email, last sign-in), live sessions, their own Mirakl keys (sealed), their tool use | `users`, `grants`, `tokens`, `oauth_tokens`, `identities`, `sessions`, `credentials`, `audit` |
| Customers of the marketplace | **nothing stored**; passed through when opted in | memory only |
| Sellers (shops) | shop ids in grants and validation results; nothing else stored | `grants`, `credentials` |
| Someone sending bad requests | their network address (process log; limiter tables) | stderr, `limit_*` |

## 5. Backups

A backup of the database contains **everything in section 2**: the whole team directory, every grant and token hash, the
audit rows so far and the limiter tables, and every sealed credential. Its sensitivity is therefore *high*, but the sealed
credentials are useless without the master key.

- **Store the master key separately from the database and its backups**, with its own access control (a secret manager, not
  the same bucket or the same volume snapshot). A backup and the key together are the whole credential store.
- A backup is a copy of **personal data** (users, audit): it falls under your retention and deletion rules too. A deletion
  or a retention period in the live database does not reach the copies. Rotate and expire backups on a schedule.
- Replacing a Mirakl key (`credential rotate-secret`) or rotating the master key does not change old backups: they still
  hold the old sealed secret and open with the old master key. After a compromise, treat old backups as exposed and
  replace the Mirakl keys themselves.
- Restoring a backup brings back tokens, grants and users as they were then (including tokens revoked afterwards, and rows
  deleted since).
- Store backups encrypted at rest (disk or object-store encryption) and restrict who can read them like the database.

A configuration file (`admin config export`, ADR-0031) is a partial copy: instance addresses, credential names (and,
with `--include-secrets`, the secrets sealed under a passphrase), workspaces and grants **with each person's email
address**. It holds no name, identity, token or audit row. Retention and erasure do not reach it: delete it after use.

## 6. Retention summary

| Data | Kept | Removed by |
|---|---|---|
| Audit rows | 90 days by default (`MB_AUDIT_RETENTION_DAYS`, 1 to 3650) | automatic purge at start and every six hours; `admin audit purge` |
| Users | until you change the database by hand | not removable through the API; disable or erase them |
| Identities | while bound | unbind, erasure |
| Sessions | until sign-out, expiry or idle limit (12 hours and 30 minutes by default) | sign-out, an owner ending every session, disabling, demotion, unbinding, erasure, the purge (start and every six hours; the Worker's daily run) |
| Personal Mirakl keys | until deleted | the person, an admin, deleting the grant or workspace, erasure |
| Tokens (rows), including the devices made by OAuth | live, then as history until `MB_AUDIT_RETENTION_DAYS` after they were revoked or expired | automatic purge (start and every six hours; the Worker's daily run) |
| OAuth codes and tokens | their lifetime (5 minutes, 1 hour, 30 days; at most the device's 90 days), then until `MB_AUDIT_RETENTION_DAYS` after they expired, were replaced or their device was revoked | the same purge |
| OAuth apps | self-registered and never approved: 24 hours; others until changed by hand | the purge; disabling stops an app but keeps its row |
| Task records and sealed results (`MB_TASKS`) | 15 minutes from creation (longer only while the server is stopped) | at the next task, every minute while `serve` runs, the purge; erasure and workspace deletion |
| Quota counters | the current UTC month | the purge (start and every six hours; the Worker's daily run) |
| Grants, workspaces, credentials, instances | until removed | the matching `remove` command |
| Limiter counters, client addresses, user ids in limiter keys | until their window ends, purged with the audit purge (start and every six hours) | clearing the tables by hand |
| Process log | host's policy | the host (journald, container log driver) |
| Writes waiting for approval: text (preview and request) | until declined or sent; an expired one until the next purge | the change of state; the purge |
| Writes waiting for approval: the row without text | until 24 hours after they end or expire | the purge; erasure |
| Mirakl responses and customer data | **not stored**, except a task result and a pending write (above) | not applicable |
| Backups | your policy | you |

## 7. Subject access, correction and erasure

Who can be asked what, and what this software can do:

- **A team member** asks what is held about them. Everything is in `users` (name, email, role), `identities`, `sessions`, `grants`, `tokens`, `audit` and, for
  personal workspaces, their own `credentials` rows (metadata only). An owner or admin can produce it: `admin user show EMAIL`, `admin grant list --user EMAIL`, `admin token list
  --user EMAIL --all` (OAuth connections are devices in that list), `admin audit list --user EMAIL --json`. The process log (host-held) may also contain their
  address if they sent refused requests, and the proxy log their address and the path they called.
- **Correction** of name and email: `admin user update` changes the name. The email is not changeable through the API in
  this version (create a new user, move grants and tokens, disable the old one); unbinding the identity makes the next
  sign-in bind again by email.
- **Erasure of a team member.** An owner runs `mirakl-bridge admin user erase --user EMAIL` (confirmation asked; `--yes`
  skips it; the admin API is `POST /users/<id>/erase`, owner only). It revokes the person's tokens, deletes their grants, task records and proposed writes (one being sent at that moment keeps its row, without its text, so that its outcome is still recorded),
  ends their sessions, deletes their bound identity and their own Mirakl keys, replaces their name and email with
  placeholders, purges their per-person limit counters and keeps the user id, so audit
  rows still point at a record that no longer says who it was (the audit history stays whole and its rows hold no
  personal values). It cannot be undone. What it does not reach: **backups** made before the erasure (they still hold the
  person; restoring one brings them back, so erase again after a restore, and rotate backups out on your retention
  schedule), the **process log** and **proxy log** on the host (they may hold the person's address; rotate them), and
  anything the person's assistant provider kept. Disabling (`user update EMAIL --disabled`) is the reversible
  alternative when erasure is not asked for.
- **Customers of the marketplace** (data subjects of the orders). The server holds **no** copy. A request to a team that
  uses `serve` about customer data is answered from Mirakl, which is the controller or processor of that data, and from
  the assistant provider's records, not from this server. What the server can show is that a person called `get_order`
  (audit), not which order or which customer.
- **Sellers.** Same: the server holds a shop id in a grant and in a validation result.

## 8. Roles under data-protection law (orientation only)

The team that runs the server decides what is processed and why. It is typically the controller (or a processor for the
marketplace operator) of the team directory and the audit log; Mirakl and the marketplace operator remain responsible for
the marketplace data; the assistant provider processes what the assistant sends it. The project's authors operate nothing:
there is no hosted service and the software sends the authors nothing; telemetry is off unless an operator turns it on
towards their own collector (`MB_OTEL`, ADR-0029; it holds no personal data) (the Cloudflare Worker variant of Phase 3 will have its own
section). Agreements with the assistant provider and with the host are yours to make.

## 9. Minimisation levers

- Leave `customer_data` and `accounting` off (the default); turn them on per workspace **and** per grant for the few people
  who need them.
- Give each person the groups and shops they need (`--groups`, `--shop-ids`); a person with a shop list never sees other
  shops' records.
- Use pass-through workspaces when you do not want the server to hold a shared Mirakl credential at all.
- Shorten `MB_AUDIT_RETENTION_DAYS` to what you need.
- Keep the log level at `warn` if you do not want client addresses at `info`.
- Revoke tokens when a device is lost or a person leaves; disable the user.
- Restrict `MB_OAUTH_CLIENT_HOSTS` to the clients you use, leave self-registration off and turn `MB_OAUTH` off if nobody
  needs it.

## 10. Protection levels

Four levels. Each thing the server handles has one. "Where" names the control. A requirement the software does not meet
is a finding (10.3).

### 10.1 What belongs to each level

| Level | What |
|---|---|
| **1 Secret** | `credentials.sealed` (shared and personal keys), the pass-through key, the master key and the keys derived from it, device and admin tokens, session cookie and CSRF values, sign-in state, OAuth codes, access and refresh tokens and app secrets, the setup code, identity provider client secrets, telemetry header values, an export passphrase, keys and tokens of the local stdio mode |
| **2 Marketplace content** | every Mirakl response, customer personal data and accounting documents included; `tasks.result`; `pending_writes` (summary, preview, notes, confirmations, request, the order, offer and thread ids it targets); the reply text of a write |
| **3 Team personal data** | `users`, `identities`, `sessions`, `grants`, `quota_usage`, `tokens` (ids, kind, name, `writes`, times), `credentials.user_id`, `audit`, everything in `tasks` but `result`, the rest of `pending_writes` (person, token, grant and workspace ids, tool, connection, operation, fingerprint, status, outcome, times), OAuth devices (the `tokens` rows with `oauth_client_id`), the ids, times and request values of `oauth_codes` and `oauth_tokens`, client addresses (process log, `limit_*`), token hashes, session and OAuth hashes |
| **4 Internal configuration** | `instances`, `credentials` metadata (`name`, `role`, `auth_kind`, `client_id`, `hint`, `shop_id`, `validation`, `kv`), `workspaces`, `oauth_clients`, `settings`, `schema_migrations`, `limit_*` keys without an address |

### 10.2 Requirements and controls

| Id | Requirement | Control |
|---|---|---|
| 1a | At rest: sealed with authenticated encryption under a key outside the database, or only a hash is stored, or not stored at all | `packages/auth/src/seal.ts`, `tokens.ts`, `identity/session.ts`, `oauth/tokens.ts`; the pass-through key stays in memory: `packages/http-app/src/mcp.ts` |
| 1b | Never in a log, an audit row, a tool result or an API answer; a new token is shown once; at most the last four characters identify a secret | `packages/core/src/secret.ts`, `redact.ts`; `packages/http-app/src/admin/views.ts` |
| 1c | In transit only over TLS; never in a URL, except the OAuth authorization code, as the protocol requires (single use, 5 minutes) | outbound: `packages/core/src/outbound.ts`, `packages/core/src/mirakl/endpoints.ts`; inbound: the reverse proxy (finding F3) |
| 1d | Can be revoked or replaced; expires where the software issues it | [key lifecycle](cryptography.md#14-key-lifecycle) |
| 2a | Not stored; where a feature has to keep it, sealed and for a bounded short time | `packages/http-app/src/tasks.ts` (sealed, 15 minutes); `packages/storage/src/pending-writes.ts` (**not sealed**, text removed when the write ends or expires: finding F1) |
| 2b | Customer data and accounting documents leave only when the workspace and the grant both allow it | `packages/auth/src/resolver.ts`, `packages/core/src/tools` |
| 2c | Never in the process log, the audit log or telemetry | `packages/http-app/src/audit.ts`, `packages/core/src/telemetry` |
| 2d | Answers are not cached by clients or intermediaries; a cache shared between processes holds no personal or shop data | `packages/http-app/src/security.ts` (`no-store`); `packages/core/src/query-cache.ts` |
| 3a | Read only by owners, admins and the person, through authenticated endpoints | `packages/http-app/src/admin/api.ts`, `panel/middleware.ts` |
| 3b | A retention period, deleted automatically where the data is a record of activity | `packages/http-app/src/audit.ts` (`purgeAudit`); section 6 |
| 3c | A person's data can be erased on request | `erase` in `packages/storage/src/sql-storage.ts`; backups and the host's logs are not reached (section 7) |
| 3d | Not sent to any third party by the server | `packages/core/src/outbound.ts`; telemetry carries no person: `packages/core/src/telemetry` |
| 3e | The database file is readable by the server's user only; encryption of disks and backups is the operator's | `packages/storage-sqlite/src` creates it with mode 0600 and warns when an existing one is open to others (finding F4); section 5 |
| 4a | Changed only by an admin or owner, and each change is audited in the same transaction | `packages/http-app/src/admin`, `packages/storage/src/sql-storage.ts` |
| 4b | Kept until removed by an admin | section 6 |

Level 1 also meets 3e, and levels 2 and 3 are not encrypted by the application beyond what 1a and 2a say.

### 10.3 Findings

| Id | Requirement not met | Detail |
|---|---|---|
| F1 | 2a | `pending_writes` holds the preview and the request of a write, reply text and possibly customer data, as plain text until the write ends or expires, and an expired one until the next purge (section 2). Writes are experimental and off by default. |
| F3 | 1c | `serve` does not terminate TLS. It refuses plain http only when a trusted proxy reports it (`MB_TRUSTED_PROXIES` and `X-Forwarded-Proto`, ADR-0038). Without a TLS proxy in front, tokens travel in clear text and it only warns at start. |
| F4 | 3e | The mode 0600 applies to a database file the server creates. An existing file keeps its mode, so a group can be given access on purpose; `serve` and the local `admin` commands only warn, and nothing is checked on Windows. |

Rows that are deleted are not overwritten (SQLite `secure_delete` is not set), so copies can remain in the file, its
write-ahead log and backups.
