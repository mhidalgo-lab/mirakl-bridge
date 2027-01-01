# Running the team server on Cloudflare

The same team server as [`mirakl-bridge serve`](self-hosting.md), on a Cloudflare Worker with a D1 database. People
connect their assistants to `https://<your-worker>/w/<workspace>/mcp` with a device token, exactly as with `serve`; the
Mirakl credentials are stored encrypted in D1. Read-only, like every mode ([ADR-0010](../adr/0010-read-only-v1.md)).
The contracts behind it are in [ADR-0019](../adr/0019-worker-contracts.md) (the Worker) and
[ADR-0021](../adr/0021-worker-operations.md) (setup, first owner, rotation, migration). The concepts (instance,
credential, workspace, grant, tokens) are those of the [self-hosting guide](self-hosting.md#how-it-fits-together); this
page covers only what differs on Cloudflare.

Nothing on this page is executed by `pnpm check:guide`: it would need a Cloudflare account. The pieces that can be
tested without one are: `scripts/test/cf-setup.test.ts` (setup against a fake wrangler), the Worker suites under
workerd (`pnpm test`) and the migration round trip (`apps/worker/test/migration.test.ts`).

## Is it for you?

Prices and limits are Cloudflare's published ones (Workers and D1 pricing pages, checked 2026-12-15); the per-call
numbers are measured by this repository (P3-09, P3-13): `pnpm bench:worker` in CI for counts, and a bench Worker on
Cloudflare for CPU time.

| | Value |
|---|---|
| What one tool call costs | 1 Worker request. D1: 5 queries plus 6 per upstream request (11 for most tools, 41 for the largest reports); about 13 to 16 rows written for a call with one upstream request (`apps/worker/test/d1-usage.test.ts` holds it to 16). CPU on Cloudflare, median of ten rounds: 11–13 ms for most tools, 17–19 ms for `whoami`, `get_order`, `get_shop` and `diagnose_order`, 28–37 ms for the reports. |
| Workers Free plan | 100,000 requests a day; **10 ms of CPU per request**. Most tool calls run close to that limit and the reports that Free still offers go over it, so expect some refused calls (`exceededCpu` in the Worker's logs). |
| D1 Free plan | 5 million rows read and **100,000 rows written a day**, 5 GB. Rows written are what runs out first: about 6,000 simple tool calls a day, fewer when reports are used. |
| Workers Paid plan | $5 a month, which includes 10 million requests, 30 million CPU ms (about two million tool calls at 15 ms) and D1's 50 million rows written a month (about three million tool calls). Beyond that, about $0.015 per thousand tool calls, mostly D1 writes ($1 per million rows). A team of 20 people making 200 calls a working day (about 90,000 calls a month) pays the $5. |
| Recommendation | **Free** to try it out with a few people and the core tools. **Paid** for regular team use: CPU stops being a limit (30 s per request), and `MB_PLAN=paid` allows larger call budgets (see [limits](cloudflare-limits.md)). |
| Where `serve` fits better | A team that needs to reach an instance on a private network (a Worker cannot), wants its data on its own machine, or has steady heavy use: one small server running `serve` has no per-call charges. |

## Prerequisites

- A Cloudflare account (the Free plan works to try it) and Node.js 24 with pnpm, to run the setup from a checkout of this
  repository: `pnpm install`.
- One free Cron Trigger on the account. The Worker uses one (purge and key rotation); the Free plan allows 5 per account,
  shared by all its Workers, and setup stops with a clear message when none is left.
- Sign in once: `pnpm --filter @mirakl-bridge/worker exec wrangler login`.
- Decide the address. By default the Worker is served at `https://mirakl-bridge.<your-subdomain>.workers.dev`. For your
  own domain (it must be on your Cloudflare account) pass `--public-url https://mcp.example.com` to setup.
- A password manager. Setup generates the **master key** that protects every stored Mirakl secret, and you must keep a
  copy outside this machine.

## 1. Set it up

```sh
pnpm cf:setup
```

It first builds the packages the Worker is bundled from, so the deployed code is always that of your checkout; if the
build fails, nothing on Cloudflare is touched. Then it does the following and tells you each step. It can be run again
at any time: it never creates a second database and never replaces a master key the Worker already has.

1. Finds the D1 database `mirakl-bridge` or creates it.
2. Writes `apps/worker/wrangler.deploy.jsonc` (git-ignored): the database id, `MB_PUBLIC_URL`, one Cron Trigger (every
   ten minutes: a key-rotation step that does nothing unless a rotation is under way, and at 03:00 UTC the daily purge;
   the Free plan allows 5 Cron Triggers per account, so it uses one) and Smart
   Placement (`"placement": { "mode": "smart" }`). One tool call makes several D1 queries and marketplace requests, so
   running the Worker near them rather than near the caller shortens a call; a `placement` you set yourself is kept.
   Smart Placement moves the Worker only once it has seen enough traffic, which a small team may never send (on the
   staging account it stayed at `INSUFFICIENT_INVOCATIONS`). In that case set the region yourself, near the location the
   dashboard shows for your D1 database, for example `"placement": { "region": "aws:us-east-1" }` for eastern North
   America, and deploy again. Measured on staging, with the database in eastern North America and callers in South
   America, a simple tool call took 0.5 s instead of 1.9 s, and the largest report 1.9 s instead of 6.9 s.
3. Deploys the Worker. Without `--public-url` the first deploy reports the `workers.dev` address and setup deploys again
   with it.
4. If the Worker has no `MB_MASTER_KEY`, generates one, **writes it to `apps/worker/.mb-master-key.env`** (readable by
   you only, git-ignored) and stores it as the Worker secret through standard input. The key is never printed and never
   an argument. **Move that file into your password manager now**; without it the stored secrets cannot be recovered if
   the Worker secret is lost.
5. Waits for the Worker to answer on `/healthz` (its first request creates the database tables).
6. Makes the first-owner link (next section) and prints the next steps.

Options: `--public-url URL`, `--name NAME` (Worker name), `--database NAME`, `--key-file PATH`, `--skip-owner-link`, and
`--exact-limiter`, which binds the optional exact per-credential limiter (a Durable Object, class `CredentialLimiter`,
binding `LIMITER`, see [ADR-0020](../adr/0020-worker-limits.md)); it needs a Workers plan that includes Durable Objects.

Settings that are not secrets (`MB_ALLOWED_INSTANCE_DOMAINS`, `MB_AUDIT_RETENTION_DAYS`, `MB_AUDIT_LOG` (audit rows also
in Workers Logs, [ADR-0040](../adr/0040-audit-log-copy-and-integrity.md)), `MB_PASS_THROUGH`, the
`MB_LIMITS_*` family, `MB_CACHE`; the full list is in [ADR-0019](../adr/0019-worker-contracts.md)) go in the `vars` of
`apps/worker/wrangler.deploy.jsonc`; setup keeps what you add there when it runs again. Run
`pnpm cf:setup` again to apply a change. If you run `wrangler deploy` yourself instead, run `pnpm build` first: wrangler
bundles the built packages (`packages/*/dist`) as they are and does not rebuild them.

## 2. The first owner

Setup ends with a link like

```text
https://mirakl-bridge.example.workers.dev/admin/bootstrap#<one-time code>
```

Open it in a browser, enter a name and an email, and the page shows your **admin token once**, with the two variables
to use it. Copy it into your password manager. (To become the owner by signing in to the panel instead, see
[sign-in to the panel](#sign-in-to-the-panel).)

What to know about the link:

- It works **once** and expires after **one hour**. Running setup again makes a new link and cancels the old one.
- The code is after the `#`, so it never reaches a server log or another site. The server stores only its hash. It is the
  one secret setup prints; treat the terminal output as sensitive until you have used it.
- Any failure (wrong, used, expired, an owner already exists) answers the same refusal, and repeated failures from one
  address are blocked for a while.

Without a browser, on the machine that runs the CLI:

```sh
export MB_ADMIN_URL=https://mirakl-bridge.example.workers.dev
mirakl-bridge admin init --remote --name "Ada Owner" --email ada@example.com --token-only
# the one-time code is read from standard input: paste it (input is hidden) or pipe it
```

## Sign-in to the panel

The Worker serves the same web panel as `serve`: people sign in with Google, GitHub, a generic OpenID Connect provider or
Cloudflare Access, and owners and admins manage the server in the browser. How to register each provider (the redirect
address is `https://<your-worker>/auth/callback/<provider>`), who may sign in, roles and the rest are in the
[admin panel guide](admin-panel.md). What is different on Workers:

- **Client secrets are Worker secrets**, set through standard input like the master key:
  `MB_GOOGLE_CLIENT_SECRET`, `MB_GITHUB_CLIENT_SECRET`, `MB_OIDC_CLIENT_SECRET`.

  ```sh
  pnpm --filter @mirakl-bridge/worker exec wrangler secret put MB_GOOGLE_CLIENT_SECRET --config wrangler.deploy.jsonc
  ```

- **Everything else is a `var`** in `apps/worker/wrangler.deploy.jsonc` (setup keeps what you add): `MB_GOOGLE_CLIENT_ID`,
  `MB_GOOGLE_HOSTED_DOMAIN`, `MB_GITHUB_CLIENT_ID`, `MB_OIDC_ISSUER`, `MB_OIDC_CLIENT_ID`, `MB_OIDC_LABEL`,
  `MB_OIDC_SCOPES`, `MB_CF_ACCESS_TEAM`, `MB_CF_ACCESS_AUD`, `MB_LOGIN_ALLOW_DOMAINS`, `MB_SESSION_IDLE_MINUTES`,
  `MB_SESSION_MAX_HOURS`, `MB_REAUTH_REQUIRE_PROOF`, `MB_LOGIN_REQUIRE_AMR`, `MB_LOGIN_REQUIRE_ACR`. Deploy again to apply a change. A half-configured provider makes the Worker answer 503 until
  fixed; `wrangler tail` names the missing setting.
- **The first owner** can sign in instead of using the admin token: the one-time code is the part of the setup link after
  the `#`; sign in, then paste it at `/auth/setup` (see [section 2](#2-the-first-owner) and the guide's
  [first owner](admin-panel.md#5-the-first-owner)). There is no `admin setup-code` on a Worker, because there is no local
  database; run `pnpm cf:setup` again for a new link while no owner exists.
- **Cloudflare Access** needs no redirect address: protect `/auth/start/cf-access` with an Access application and give the
  Worker the team and the application's AUD tag. Do not put `/w/` or `/admin/api/` behind Access.
- Sessions and identities live in D1; expired sessions are purged by the daily scheduled run with the audit rows.

## Opt-in writes (experimental)

Writes are off. They need `MB_WRITES` and `MB_WRITES_EXPERIMENTAL` set to `"true"` as `vars`, plus the workspace, grant
and device-token switches ([ADR-0024](../adr/0024-opt-in-writes.md)). `MB_WRITE_LIMIT_GRANT` (default 20 a day),
`MB_WRITE_LIMIT_DEPLOYMENT` (200) and `MB_WRITE_PRICE_CHANGE_PCT` (20) are optional `vars`. So is
`MB_WRITE_CARRIER_DOMAINS` (none: any domain), the domains a tracking page set by a write may be on, subdomains included
([ADR-0036](../adr/0036-carrier-domain-allow-list.md)). The write path costs a call
up to 8 more D1 queries ([limits](cloudflare-limits.md#writes)) and the daily purge also deletes ended pending writes.

## Views (MCP Apps)

Off. Set `MB_VIEWS` to `"true"` in `vars` to offer [views](configuration.md#views-mcp-apps) to clients that support MCP
Apps over protocol revision 2026-07-28 ([ADR-0033](../adr/0033-mcp-apps-views.md)).

## Output schemas

Off. Set `MB_OUTPUT_SCHEMAS` to `"true"` in `vars` to send the [output schema](configuration.md#output-schemas) of every
tool in `tools/list`. The list is then larger and costs more CPU, most of it on the first list of a new isolate; that
was not measured on the Free plan.

## Self-monitoring (optional)

Set the vars `MB_OTEL=true` and `MB_OTEL_ENDPOINT`, and store any API key with `wrangler secret put MB_OTEL_HEADERS`,
to send traces, metrics and logs to your own OTLP collector. See [self-monitoring](observability.md).

## MCP Tasks

Not offered on the Worker: it cannot keep work running reliably after it has answered. Setting `MB_TASKS` stops the
Worker with a configuration error ([ADR-0030](../adr/0030-mcp-tasks.md)).

## OAuth for MCP clients

With at least one sign-in provider configured, the Worker also lets claude.ai, the Claude mobile apps and IDEs connect
with OAuth instead of a pasted token (see [Connecting with OAuth](oauth.md)). It is off until you turn it on, and needs
nothing beyond the sign-in settings above. Two `vars` in `apps/worker/wrangler.deploy.jsonc`:

- `MB_OAUTH`: `"true"` turns it on.
- `MB_OAUTH_CLIENT_HOSTS`: comma-separated host names whose apps may identify themselves by address
  (`*.example.com` allowed); without it any public host may.

Notes for Workers:

- Web clients call the server from the internet, so use the address clients can reach (`MB_PUBLIC_URL`), preferably a
  custom domain. The `/.well-known/` and `/oauth/` paths belong to the Worker's route; do not put them behind Cloudflare
  Access.
- The metadata, token, revocation and registration endpoints are called by clients without any sign-in. Besides the
  optional `EDGE_RATE_LIMIT` binding ([limits](cloudflare-limits.md)), add a Cloudflare rate-limiting rule for
  `/oauth/*` and `/.well-known/*` on your zone; the rule is described in
  [Connecting with OAuth](oauth.md#9-on-cloudflare-workers).
- The Cron Trigger's purge also deletes expired OAuth codes and tokens; it uses no extra trigger.
- A move from `serve` carries the connected apps and the devices but not codes or tokens, so apps connect again once
  ([section 6](#6-moving-from-serve-to-the-worker)).

## Public tool catalogue

`MB_PUBLIC_CATALOGUE` set to `"true"` as a `var` serves `/catalogue/mcp`: tool, prompt and reference lists without a
token, every call refused ([ADR-0032](../adr/0032-public-tool-catalogue.md), and the
[self-hosting guide](self-hosting.md#public-tool-catalogue)). It makes no D1 query beyond the start
(a cold isolate still checks its migrations). Its limits are counted per isolate,
so add the edge limit or a rate limiting rule for `/catalogue/` ([limits](cloudflare-limits.md)): each request still
counts against the Worker's daily allowance. Off by default.

## Back-office links

`MB_BACKOFFICE_LINKS` as a `var` (the JSON as text) adds back-office links to single-record answers in every workspace
([form and rules](configuration.md#back-office-links)). Off by default.

## 3. Add credentials, workspaces and people

Manage the Worker with the remote admin CLI: set `MB_ADMIN_URL` and `MB_ADMIN_TOKEN` and use the same commands as in the
[self-hosting guide](self-hosting.md#10-remote-admin). There is no local database on a Worker, so only the remote target
works.

```sh
export MB_ADMIN_URL=https://mirakl-bridge.example.workers.dev
export MB_ADMIN_TOKEN=...        # the admin token from the first-owner page
mirakl-bridge admin instance add --name harbor --url https://harbor-lane.mirakl.net
printf '%s\n' "$MIRAKL_API_KEY" | mirakl-bridge admin credential add --instance harbor --name operator --role operator --secret-stdin
mirakl-bridge admin credential validate operator
mirakl-bridge admin workspace add --slug harbor --name "Harbor Lane Market" --instance harbor --credential operator
mirakl-bridge admin user add --name "Grace Member" --email grace@example.com
mirakl-bridge admin grant add --workspace harbor --user grace@example.com
mirakl-bridge admin token create --user grace@example.com --workspace harbor --name laptop --token-only
```

The Mirakl key travels in the request body over HTTPS, is probed against the instance, sealed with the master key and
never shown again. Connect an assistant as in [section 9 of the self-hosting guide](self-hosting.md#9-connect-an-assistant),
with `https://<your-worker>/w/<slug>/mcp` as the address.

A Worker has no reverse proxy to configure: TLS is Cloudflare's, and the client address for the failure limit is the
`CF-Connecting-IP` header Cloudflare sets. `/healthz` answers `ok`.

**Minimum TLS version (custom domain).** Set the zone's minimum TLS version to 1.2: in the dashboard, SSL/TLS, Edge
Certificates, **Minimum TLS Version**
([Cloudflare's page](https://developers.cloudflare.com/ssl/edge-certificates/additional-options/minimum-tls/)). It applies
to every proxied host name of the zone. Cloudflare's default cipher list still has older suites; narrowing it needs their
Advanced Certificate Manager add-on
([cipher suites](https://developers.cloudflare.com/ssl/edge-certificates/additional-options/cipher-suites/)). On a
`workers.dev` address TLS is Cloudflare's and these zone settings do not exist. Neither was tried on a deployed Worker.

With an `https` public URL the Worker refuses plain `http` requests with 421. Leave the zone's "Always Use HTTPS"
off for this host name if you want API clients that use `http` by mistake to see the error instead of a redirect.

## 4. Limits on the Free plan

A Worker invocation on the Free plan has 10 ms of CPU and 50 subrequests (Cloudflare Workers limits, checked
2026-12-15), and D1 has daily row limits. The server is built for them:

- Scheduled work is split into small steps. The daily run purges audit rows older than `MB_AUDIT_RETENTION_DAYS` and
  expired limiter rows in batches of 500 (at most 10 batches per kind and run) and deletes an expired setup code; a
  rotation step re-wraps at most 8 credentials. Together they stay under 50 D1 queries.
- `MB_PLAN` (default `free`) sets the per-call budget to what fits one invocation: on Free, 5 upstream requests a call,
  so that even the worst case (every request retried, a first OAuth exchange) stays under 50 subrequests including D1
  queries; tools that may need more are hidden and `whoami` names them (on Free, three of the reports). On Paid, 20 by
  default and up to 100. Details: [limits](cloudflare-limits.md).
- CPU: most tool calls take 11–13 ms on Cloudflare (median), the reports 28–37 ms; the Free plan allows 10 ms, so some
  calls fail there with `exceededCpu`. This is the main reason to choose Paid for regular use.
- The per-device, per-person and per-credential limits are kept in D1, so they hold across all the isolates that serve the
  Worker (measured in `apps/worker/test/two-isolates.test.ts`). Under bursts across many isolates the per-operation
  pacing is approximate (it is checked, then recorded); the optional exact limiter (a Durable Object per credential,
  `pnpm cf:setup --exact-limiter`) makes it exact and takes the gate's queries off D1 (a call with one upstream request
  makes 5 D1 queries instead of 11). On staging it made calls 43% shorter and used 17% less Worker CPU (P3-11);
  Durable Objects are on both plans, and their requests and storage are billed apart from the Worker's.

## 5. Rotating the master key

The Worker opens a stored secret on every request, so it must always hold the key a secret is wrapped with (L-216): give
it both keys first, let it re-wrap in the background, then drop the old one. The Worker does the re-wrapping itself, a few
credentials every ten minutes, and records its progress.

```sh
# 1. a new key; keep the old one from your password manager (or the file setup wrote)
NEW_KEY="$(mirakl-bridge admin key generate --version 2)"
OLD_KEY="$(sed -n 's/^MB_MASTER_KEY=//p' apps/worker/.mb-master-key.env)"

# 2. give the Worker both, in one deployment (the two names must never hold the same version at once)
printf '{"MB_MASTER_KEY":"%s","MB_MASTER_KEY_PREVIOUS":"%s"}' "$NEW_KEY" "$OLD_KEY" |
  pnpm --filter @mirakl-bridge/worker exec wrangler secret bulk --config wrangler.deploy.jsonc

# 3. save the new key where the old one was kept (password manager first), then forget the variables
( umask 077 && printf 'MB_MASTER_KEY=%s\n' "$NEW_KEY" > apps/worker/.mb-master-key.env )
unset NEW_KEY OLD_KEY
```

Then watch it:

```sh
mirakl-bridge admin key status
```

```text
Master key: v2 (known: v1, v2)
Scheduled rotation: running; 16 re-wrapped, 0 unreadable; last run 2026-12-15T03:20:00.000Z
```

When it says `complete`, every secret is on the new key; remove the old one:

```sh
pnpm --filter @mirakl-bridge/worker exec wrangler secret delete MB_MASTER_KEY_PREVIOUS --config wrangler.deploy.jsonc
```

If it says `attention`, some credentials could not be re-wrapped. `key status` lists each by name, id and reason
(`unknown-version`: the Worker does not hold the key that wrapped it; `wrong-key` or `malformed`: the record does not
open with the keys given). Nothing is lost and nothing was skipped silently: add the missing key to
`MB_MASTER_KEY_PREVIOUS` (comma-separated, `v1:...,v0:...`) and the Worker starts a new pass at once, or replace the
secret with `credential rotate-secret`. The log names the same credentials by id and label, never a value.

Keep the previous key until `complete`: removing it earlier makes the credentials still on it unreadable and every
workspace that uses them fail. Rotation protects the database as it is now, not old backups; if a key was
**compromised**, also rotate the Mirakl secrets themselves ([cryptography inventory](../security/cryptography.md)).

## 6. Moving from `serve` to the Worker

You can export a `serve` database and import it into the Worker's D1 database. People keep their device tokens and
workspaces (only the address changes); the Mirakl secrets are re-wrapped under the Worker's master key without ever being
decrypted. The server is stopped while this happens, so plan a short window. Apps connected with OAuth are exported
(the apps and their device rows) but their codes and tokens are not, and a new address is a new issuer: people approve
those apps again once ([Connecting with OAuth](oauth.md)).

1. **Set up the Worker without an owner**, so its database is empty: `pnpm cf:setup --skip-owner-link`. Note the
   master key file it wrote.
2. **Make an admin token for the Worker**, while the old server still runs: `mirakl-bridge admin token create --kind
   admin --user <owner email> --name worker --expires-days 30 --token-only`. Tokens are exported (as hashes), so it
   works against the Worker once the import is done; the Worker has no other way in until an owner has a token.
3. **Stop `serve`** and keep it stopped. The export is a snapshot; anything written afterwards would be lost.
4. **Export** on the machine that has the database (and its `MB_DATABASE`, `MB_MASTER_KEY`):

   ```sh
   mirakl-bridge admin export --out export.json
   ```

   It refuses a database of another schema version (run a local admin command once with the new version to migrate
   it) and one that was written to while it was read. `--skip-audit` leaves the audit trail behind: the Free plan allows
   100,000 rows written a day and each audit row costs several, so a very large trail is better skipped or imported
   in parts on a Paid plan.

5. **Prepare the SQL.** It re-wraps every secret from the server's key to the Worker's:

   ```sh
   MB_MASTER_KEY="$(...the serve master key...)" \
     mirakl-bridge admin import-sql --in export.json --out import.sql \
       --target-key-file apps/worker/.mb-master-key.env
   ```

   If some secrets are still on an older key, set `MB_MASTER_KEY_PREVIOUS` too. Any secret that cannot be opened is
   listed by name and nothing is written.

6. **Apply it** to the Worker's database. It runs as one transaction:

   ```sh
   pnpm --filter @mirakl-bridge/worker exec wrangler d1 execute mirakl-bridge --remote \
     --config wrangler.deploy.jsonc --file "$PWD/import.sql"
   ```

7. **Check** with the remote admin CLI (`MB_ADMIN_URL` set to the Worker, `MB_ADMIN_TOKEN` the admin token you made
   in step 2): `mirakl-bridge admin workspace list`, then a tool call from an assistant, then `admin audit list`. Give
   people the new address; their device tokens work unchanged.
8. **Delete `export.json` and `import.sql`**, and retire the old server and its database file once you are happy.

Both files hold token hashes, sealed secrets, emails and the audit trail. They are created readable by you only, never
printed and never overwritten without `--force`.

**What "stale" means.** The import refuses, and changes nothing, when (a) the export's schema version differs from the
Worker's; (b) the export is more than 24 hours old (`--max-age-hours`, 1 to 168), measured when the SQL is prepared and
again by D1's own clock when it is applied; (c) the Worker's database already holds users, instances, credentials,
workspaces, grants or tokens; or (d) the source database changed while it was exported. The error names the guard:
`schema_version_matches`, `export_is_fresh` or `target_is_empty`. To import again after a refusal, fix the cause and
export again.

The round trip back (Worker to `serve`) is not supported as a command; a D1 backup (`wrangler d1 export`) is a SQLite
dump you can load into a new `serve` database if you ever need to leave.

## 7. Backups, upgrades and troubleshooting

- **Backups.** `wrangler d1 export mirakl-bridge --remote --output backup.sql` dumps the database (sensitive, like any
  backup); D1 Time Travel can restore a point in time. Back up the master key separately: a database backup is useless
  without it.
- **Upgrades.** Pull the new version, `pnpm install`, and run `pnpm cf:setup` again (it builds and redeploys). The
  Worker migrates its database on its first request; a database written by a newer version makes an older Worker answer 503 and log
  why. Migration 5 (opt-in writes) copies the audit table once: on the Free plan with a large audit history, lower
  `MB_AUDIT_RETENTION_DAYS` and let the daily purge run before upgrading, so the copy stays within D1's limits.
- **503 `MB_SERVER_BUSY` on every request.** The Worker could not start: read `wrangler tail`. Messages name settings,
  never values (a missing `MB_MASTER_KEY`, a malformed `MB_PUBLIC_URL`, a D1 binding that is not `DB`).
- **421 `MB_HOST_REFUSED`.** The address you use is not `MB_PUBLIC_URL`. Fix the address, or set `--public-url` and run
  setup again.
- **A client cannot find the authorization server or fails to connect with OAuth.** Check that
  `https://<your-address>/.well-known/oauth-protected-resource/w/<workspace>/mcp` answers JSON and that
  `MB_OAUTH` is `true`. More in [Connecting with OAuth](oauth.md#11-troubleshooting).
- **The first-owner link says it is not valid.** It expired, was used, or an owner exists. If nobody has an admin token,
  run `pnpm cf:setup` again (it makes a new link while there is no owner).
- **`cf:setup` says wrangler is not signed in.** Run the `wrangler login` command from the prerequisites.
