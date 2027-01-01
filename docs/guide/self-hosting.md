# Self-hosting the team server

`mirakl-bridge serve` runs one HTTP server for a team. People connect their AI assistants to
`https://<your-server>/w/<workspace>/mcp` with a personal device token; the server holds the Mirakl credentials
(encrypted) so that nobody else has to. It is read-only like the local mode ([ADR-0010](../adr/0010-read-only-v1.md)).
The contracts behind it (URLs, token formats, environment names, error codes) are in
[ADR-0018](../adr/0018-team-server-contracts.md); what it protects and how is in the
[threat model](../THREAT_MODEL.md) and the [security inventories](../security/). People manage it in a web panel with
sign-in: see the [admin panel guide](admin-panel.md).

The command blocks marked below are executed by `pnpm check:guide` against an invented marketplace on loopback, so they
stay correct. What cannot run there is said where it appears: installing from npm, containers, a real TLS proxy, real
instance addresses and the assistants' own configuration.

## How it fits together

| Term | What it is |
|---|---|
| Instance | A Mirakl marketplace address (`https://<your-instance>.mirakl.net`) and, for OAuth, which authentication server its credentials belong to. |
| Credential | One Mirakl key for an instance: an operator API key or token, an OAuth client, or a shop (seller) API key. Stored encrypted; never shown again after it is saved (only its last four characters). |
| Workspace | What people connect to: an instance and a credential (or, in pass-through mode, the caller's own key), the tool groups it offers, and two data switches (customer data, accounting). Its address is `/w/<slug>/mcp`. |
| User | A person. Role `owner` (everything, including instances, credentials and admins), `admin` (workspaces, grants, members, tokens) or `member` (only uses workspaces). |
| Grant | Lets one user use one workspace: a subset of its tool groups, its own data switches and, on operator workspaces, an optional list of shops. What a person can do is the workspace **and** the grant. |
| Device token | A secret `mbd_…` that opens exactly one workspace for one user, from one device. Shown once. Expires (default 90 days). |
| Admin token | A secret `mba_…` for the admin API and the remote admin CLI. Shown once. Expires (default 30 days). |

## What you need

- Node.js 24 or newer on the host (or Docker), and a place for one SQLite file (the database) that you back up.
- Your Mirakl instance address and one credential for it: an operator API token, or a shop API key for a seller
  workspace.
- A way to put TLS in front of the server (a reverse proxy or load balancer). The server speaks plain HTTP and listens
  on `127.0.0.1:8787` unless you say otherwise.

## Install

From npm (not run by the check, it needs the network):

```sh
npm install --global mirakl-bridge
mirakl-bridge --version
```

### Docker

A signed image runs the same `mirakl-bridge serve` with the same environment variables, so everything below applies to
it: see [Docker](#docker-1) for running it, admin commands in the container, and verifying the signature.

## 1. Settings

Everything is configured with environment variables; secrets are never command-line arguments. The commands below read
the Mirakl address and key from `MIRAKL_URL` and `MIRAKL_API_KEY`. Set them in your shell first (not run by the check,
which points both at an invented marketplace on loopback and turns on `MB_TEST_MODE=true`; real deployments never need
that setting):

```sh
export MIRAKL_URL=https://<your-instance>.mirakl.net
export MIRAKL_API_KEY=<the operator API token>   # use a secret store; do not type it into shared shell history
```

Then the database and the master key. The master key encrypts every stored Mirakl secret; it lives only in the
environment, never in the database. Keep a copy in your secret manager, **separate from the database backups**: without
it the stored secrets cannot be read, and with it next to a backup they can.

The server reads its secrets (`MB_MASTER_KEY`, `MB_MASTER_KEY_PREVIOUS`, the sign-in client secrets) from the
environment. Where you run a secret manager, keep them only there and inject them when the process starts, instead of
writing them into a unit file, a compose file or a shell profile:

- a process or systemd service: start `serve` through the manager's own run command, or a small wrapper that reads each
  value from the manager into a variable and then `exec`s the server;
- Kubernetes: a secret filled by the manager's operator, mapped to the variable with `secretKeyRef`;
- Cloudflare: `wrangler secret put`, piping the value from the manager's command so that it never touches a file.

<!-- check-guide -->
```sh
export MB_DATABASE="${MB_DATABASE:-$PWD/bridge.db}"      # for example /var/lib/mirakl-bridge/bridge.db
export MB_MASTER_KEY="$(mirakl-bridge admin key generate)"
```

The database file is created readable by its owner only (mode 0600). Run the server as a dedicated user and keep the
directory private. An existing file keeps its mode: when users other than the owner can read or write it, or its `-wal`
or `-shm` file, the server and the local `admin` commands log a warning and change nothing (not on Windows).

## 2. First owner

`admin init` creates the first owner and prints their admin token once (here captured into a variable instead of
printed). It refuses to run twice. The token is for [managing the server remotely](#10-remote-admin) and is valid for
30 days.

<!-- check-guide -->
```sh
export OWNER_TOKEN="$(mirakl-bridge admin init --name "Ada Owner" --email ada@example.com --token-only)"
mirakl-bridge admin user list
```

Local `admin` commands (on this host, with `MB_DATABASE` and `MB_MASTER_KEY` set) need no token: whoever runs commands on
the host and holds the master key is trusted, and every command still goes through the same validation and audit as the
admin API. Do not export the token as `MB_ADMIN_TOKEN` for them: with `MB_ADMIN_URL` and `MB_ADMIN_TOKEN` set, the CLI
manages the remote server instead (and `--local` forces the local database).

To use the web panel, enable at least one sign-in provider and make the first owner by signing in with a one-time code
from `admin setup-code` (on a server with no owner yet). The whole procedure, with the provider settings, is in the
[admin panel guide](admin-panel.md). Signing in to the panel (here with a generic single sign-on provider):

![Sign-in page of the panel](img/panel/sign-in.png)

## 3. Instances

An instance is the address of a Mirakl marketplace. The server limits where it will connect, because it sends
credentials there ([threat model T19](../THREAT_MODEL.md)):

- `https` only, no credentials, query or fragment in the address, no port;
- a host under `mirakl.net`, or under a domain you list in `MB_ALLOWED_INSTANCE_DOMAINS` (comma-separated; the domain
  and everything under it);
- no address literals and nothing that resolves to a private address (loopback, link-local, private ranges), unless
  `MB_ALLOW_PRIVATE_ADDRESSES=true`. Custom domains are looked up when the instance is added, when the server
  starts and again before requests to it (cached for a minute), so a name that later points inside your network is
  refused. If DNS is down at start, the server refuses to start and says which instance's host could not be resolved
  (an address nobody could check is not trusted); start it again when DNS answers. One gap remains: the lookup and the
  connection are two lookups, so a name that answers differently within the minute can still slip through. If that
  matters, also block private ranges for this host in your firewall;
- OAuth client secrets are sent only to one of Mirakl's authentication servers, chosen per instance with
  `--environment production|test|preprod|dev` (default production). A client made in a test environment is refused,
  like a wrong secret, by the production authentication server, so pick the environment the instance belongs to.

The policy is checked again at every start: `serve` refuses to start, and lists why, when a stored instance no longer
fits it (for example after you remove a domain from `MB_ALLOWED_INSTANCE_DOMAINS`).

<!-- check-guide -->
```sh
mirakl-bridge admin instance add --name harbor --url "$MIRAKL_URL"
mirakl-bridge admin instance add --name harbor-test --url https://harbor-lane-test.mirakl.net --environment test
export MB_ALLOWED_INSTANCE_DOMAINS=marketplace.example.com   # a marketplace on its own domain; keep this set for serve too
mirakl-bridge admin instance add --name custom --url https://marketplace.example.com
mirakl-bridge admin instance list
```

## 4. Credentials

A credential is stored with its instance, a name, a role and how it authenticates:

| Credential | `--role` | `--auth` | Notes |
|---|---|---|---|
| Operator API key | `operator` | `api-key` (default) | |
| Operator token | `operator` | `bearer` | |
| Operator OAuth client | `operator` | `oauth2` plus `--client-id` | The secret is the client secret. |
| Shop API key | `seller` | `api-key` | One shop. `--shop-id N` only for a seller user with several shops. |

The secret comes from an environment variable (`--secret-env NAME`) or standard input (`--secret-stdin`, typed without
echo or piped), never from an argument. **The key is tested against the instance before it is stored:** one that does
not authenticate, or that authenticates as the other role (a shop key declared as operator), is refused and nothing is
stored. When the instance cannot answer (network trouble, API switched off) the key is stored with validation `unknown`;
run `credential validate` later. The last result is shown by `credential show`.

<!-- check-guide -->
```sh
mirakl-bridge admin credential add --instance harbor --name operator --role operator --secret-env MIRAKL_API_KEY
mirakl-bridge admin credential add --instance harbor --name shop-2001 --role seller --secret-env MIRAKL_SELLER_KEY
mirakl-bridge admin credential validate operator
mirakl-bridge admin credential list
```

To replace a key (rotated on the Mirakl side), use `rotate-secret`. The new key is probed first; a bad one changes
nothing. The credential keeps its id, so workspaces and grants carry on. (This is the Mirakl key; the server's own master
key is [rotated separately](#15-master-key-rotation).)

<!-- check-guide -->
```sh
mirakl-bridge admin credential rotate-secret operator --secret-env MIRAKL_API_KEY
```

Only owners create, replace or delete credentials. A credential still used by a workspace cannot be deleted.

## 5. Workspaces

A workspace turns a credential into something people can connect to. Its tool groups are `core, orders, offers, shops,
catalog, imports, diagnostics, messages, reports` by default, plus `accounting` when asked. The two data switches are
**off by default**:

- `--customer-data` shows customer names, addresses, phone numbers and customer-written text
  ([ADR-0013](../adr/0013-customer-data-opt-in.md));
- `--accounting` offers the accounting documents (invoices and credit notes, [ADR-0017](../adr/0017-phase-6-groups-and-accounting.md)).

A switch reaches a person only when the workspace **and** their grant both allow it, so turning one on in a workspace
shows nothing until grants say so. **Turning a switch on, for a workspace or for a grant, needs an owner**; an admin
can turn one off, and can change everything else. The switches reach personal and financial data, so widening them is
the owner's decision ([ADR-0018](../adr/0018-team-server-contracts.md)). Customer personal data goes to the assistant and its provider; decide that with
your data-protection lead before you turn it on ([data protection](../security/data-protection.md)).

<!-- check-guide -->
```sh
mirakl-bridge admin workspace add --slug harbor --name "Harbor Lane Market" --instance harbor --credential operator
mirakl-bridge admin workspace add --slug pine --name "Pine & Pebble Outfitters" --instance harbor --credential shop-2001 --groups core,orders,offers,messages
mirakl-bridge admin workspace update harbor --customer-data --accounting
mirakl-bridge admin workspace update harbor --no-customer-data
mirakl-bridge admin workspace show harbor
```

The role of a workspace is its credential's role: an operator workspace offers the marketplace-wide tools, a seller
workspace only a shop's own data.

### Writes (experimental)

Write tools ([ADR-0024](../adr/0024-opt-in-writes.md)) are off and unverified on a real Mirakl instance. A person gets
them only when **every** switch is on: `MB_WRITES=true` and `MB_WRITES_EXPERIMENTAL=true` for the deployment; `--writes`
and `--writes-experimental` on the workspace; `--writes` on the person's grant; and a device token made with `--writes`.
Turning any of them on, and `--approval-policy client` (the client's own confirmation prompt instead of the panel),
needs an owner; an admin can turn them off and set the policy back to `panel`. In the panel they sit in a fieldset next
to a warning that says what the deployment allows. Each change leaves an audit row (`workspace.writes`, `grant.writes`,
`token.create_writes`).

```sh
mirakl-bridge admin workspace update harbor --writes --writes-experimental
mirakl-bridge admin grant update "$GRANT_ID" --writes
mirakl-bridge admin token create --user grace@example.com --workspace harbor --name writer --writes --token-only
mirakl-bridge admin workspace update harbor --no-writes
```

### Pass-through workspaces

In a pass-through workspace the server stores no Mirakl key. Each request carries its own shop or operator key in
`X-Mirakl-Authorization`, used for that request only: never stored, logged, audited or echoed, and sent only to the
workspace's instance. The caller still needs a device token (identity, grant, limits and audit stay the server's). Use
it when a team does not want a shared credential. It must be switched on with `MB_PASS_THROUGH=true` (for `serve` and
for the admin commands that create such a workspace), and a workspace has a role instead of a credential:

<!-- check-guide -->
```sh
export MB_PASS_THROUGH=true
mirakl-bridge admin workspace add --slug byok --name "Bring your own key" --instance harbor --mode pass-through --role seller
```

A request to a stored workspace that carries `X-Mirakl-Authorization` is refused (`MB_PASS_THROUGH_NOT_ALLOWED`), and a
pass-through workspace is not served (`MB_WORKSPACE_UNAVAILABLE`) while `MB_PASS_THROUGH` is off. Note that with
pass-through, the server cannot narrow a caller by what the key allows beyond the role: the key decides what Mirakl
returns.

In the panel, the Workspaces page lists every workspace and its address:

![The Workspaces page](img/panel/workspaces.png)

## 6. People and grants

Add people first. A member can use the workspaces they are granted and nothing else. Admins manage members, workspaces,
grants and tokens but not instances, credentials, other admins or owners (owners only).

A grant gives one person a subset of a workspace: the tool groups (default: the workspace's), the two data switches
(default off) and, **on operator workspaces only**, a list of shops (`--shop-ids`). Without a list the person sees every
shop; with one, every tool is narrowed to those shops:

- tools that take shop arguments are narrowed to the list, and a shop outside it is refused before any request with
  `MB_SHOP_NOT_GRANTED`;
- tools that return one record check the record's shop after the answer arrives: a record of another shop answers
  `MB_NOT_FOUND`, the same as a record that does not exist, and nothing of it is returned;
- reference data (the same for every shop) stays available;
- tools that cannot be narrowed (shipments, returns and message-thread lists carry no shop) are not offered at all to a
  narrowed grant.

Which tool is in which mode is in [tool conventions: shop scope](../dev/tool-conventions.md). A seller workspace has no
list: its credential already sees one shop.

<!-- check-guide -->
```sh
mirakl-bridge admin user add --name "Grace Member" --email grace@example.com
mirakl-bridge admin user add --name "Linus Limited" --email linus@example.com
mirakl-bridge admin user add --name "Sam Seller" --email sam@example.com
mirakl-bridge admin grant add --workspace harbor --user grace@example.com
GRANT_ID="$(mirakl-bridge admin grant add --workspace harbor --user linus@example.com --shop-ids 2001,2002 --groups core,orders,shops --json | sed -n 's/.*"id": "\(grt_[a-z0-9]*\)".*/\1/p' | head -1)"
mirakl-bridge admin grant add --workspace pine --user sam@example.com
mirakl-bridge admin grant update "$GRANT_ID" --shop-ids 2001
mirakl-bridge admin grant list --workspace harbor
```

`grant update "$GRANT_ID" --all-shops` removes the list again. Turning `--customer-data` or `--accounting` on in a grant
needs an owner, like in a workspace. Changes to a grant, a workspace, or a user's role or disabled
state take effect on the next request: there is nothing cached.

### Quotas

A quota bounds what each person uses of a workspace per UTC day and month, in tool calls and in Mirakl requests
([ADR-0028](../adr/0028-grant-quotas.md)). None is set by default. The workspace's quota is what **each** of its grants
gets (not a shared pool); a grant can override any field, or lift it with `unlimited`. Owners and admins set both.

<!-- check-guide -->
```sh
mirakl-bridge admin workspace update harbor --calls-per-day 500 --upstream-per-month 20000
mirakl-bridge admin grant update "$GRANT_ID" --calls-per-day unlimited --upstream-per-day 200
mirakl-bridge admin grant update "$GRANT_ID" --calls-per-day inherit    # follow the workspace again
mirakl-bridge admin workspace update harbor --calls-per-day none        # remove
mirakl-bridge admin workspace usage harbor
```

A call over a quota is answered with `MB_QUOTA_EXCEEDED`, which names the quota and when it resets; `tools/list` and
connecting keep working, and `whoami` shows what is left (it is a tool call, so it counts too). What to know:

- A call is counted only while a quota applies to the person, so a new quota starts from zero.
- A call reserves the most requests its tool may make and gives back what it did not use, so it can be refused while a
  few requests are still left. Retries are the only way to pass an upstream quota, by less than `MB_CALL_BUDGET` per
  call in flight.
- A write takes two calls (preview, then the approved send) when the client asks you to approve.

### Tasks (experimental)

`MB_TASKS=true` lets clients that support MCP Tasks run the offer export and the composite reports in the background
and poll for the result ([ADR-0030](../adr/0030-mcp-tasks.md); what a task is, in the
[configuration guide](configuration.md#tasks-experimental)). On a team server:

- A task is visible only to the person, device token and workspace that made it. Revoking the token, removing the grant
  or disabling the user stops its work within seconds and hides its result; removing or replacing the Mirakl key it
  started with stops its work too.
- Results are kept sealed in the database for at most 15 minutes (longer only while the server is stopped) and are
  never exported. A person may have 3 tasks
  running and 20 recent ones; the server runs 8 at once.
- Each task is one tool call for quotas and the audit (`tasks.create.<tool>`, then the call's row). Polling counts in
  the per-device request limit.
- Processes that share the database can all answer a poll; the work stays in the process that took the call, and a
  restart fails it. Pass-through workspaces never use tasks.

### Erasing a person

When someone leaves, or asks to be forgotten, an owner erases them. The command revokes their tokens, deletes their
grants and replaces their name and email with placeholders; the user id stays, so the audit rows that mention it keep
their meaning without saying who it was. It cannot be undone, so it asks for confirmation (`--yes` skips the question
in scripts). `--user` takes the email or the id; `--json` prints the erased user.

```sh
mirakl-bridge admin user erase --user linus@example.com          # asks: Erase linus@example.com ...? [y/N]
mirakl-bridge admin user erase --user usr_<id> --yes --json
```

For example, a person added by mistake and erased at once:

<!-- check-guide -->
```sh
mirakl-bridge admin user add --name "Temporary Person" --email temp@example.com
mirakl-bridge admin user erase --user temp@example.com --yes
mirakl-bridge admin user list
```

To stop someone's access without erasing them, use `user update <email> --disabled` (reversible) or
`token revoke`. What erasure does and does not remove is in [data protection](../security/data-protection.md).

To make someone sign in again from scratch, unbind their identity: `mirakl-bridge admin user unbind --user EMAIL`
removes the stored sign-in identity and ends their browser sessions; their next sign-in binds again by verified email.
Admins can do this for members, owners for anyone. The panel's Users page offers the same.

The grant editor, with the shop picker for an operator workspace:

![The grant editor with the shop picker](img/panel/grant-editor.png)

## 7. Devices and tokens

Each person gets one device token per device, for one workspace. Tokens are shown **once**, when they are made: the
server keeps only a hash, so a lost token is replaced, not recovered. They expire after 90 days unless you say
`--expires-days N`. A person can hold at most 10 live device tokens. To revoke, use the token's id from `token list`;
revoking is immediate. A person can be given at most 20 device tokens an hour. Making a token **for someone else** is
owner-only (the CLI needs an owner's admin token, the panel asks the owner to sign in again); admins make tokens for
themselves only, and on a `personal` workspace (bring your own key) nobody makes a token for another person: each person
creates their own under Account, because it runs on their own Mirakl key. Revoked and expired tokens are deleted when the
audit retention has passed. Demoting an admin to member revokes their admin tokens. Disabling a user or removing a grant also stops their tokens at once, and deleting a workspace
revokes its tokens.

A device token is read-only unless it is made with `--writes` (the Connect page has an unticked box for it, offered only
when the person's grant allows writes); `token list` and My devices show which tokens may write.

Hand the token to the person through your own channel (a password manager's share, not chat or email), and ask them to
keep it in an environment variable or their client's secret store, not in a repository.

<!-- check-guide -->
```sh
export MIRAKL_BRIDGE_TOKEN="$(mirakl-bridge admin token create --user grace@example.com --workspace harbor --name laptop --token-only)"
export LINUS_TOKEN="$(mirakl-bridge admin token create --user linus@example.com --workspace harbor --name laptop --expires-days 30 --token-only)"
OLD_ID="$(mirakl-bridge admin token create --user grace@example.com --workspace harbor --name old-phone --json | sed -n 's/.*"id": "\(tkn_[a-z0-9]*\)".*/\1/p' | head -1)"
mirakl-bridge admin token list --workspace harbor
mirakl-bridge admin token revoke "$OLD_ID"
```

People connect from the panel's Connect page: it shows the workspace address, creates a device token (shown once) and gives the settings for each client. The settings below carry a placeholder instead of a token.

![The Connect page](img/panel/connect.png)

On a workspace in personal-keys mode, each person first stores their own Mirakl key under My keys. The server checks it when it is saved, keeps it encrypted and never shows it again:

![My keys page](img/panel/my-keys.png)

## 8. Run the server

`serve` refuses to start on a missing or wrong master key (every stored secret is opened once at start), an unreadable
database, or a stored instance that breaks the instance policy, and says why. It prints one line when it is listening,
purges old audit rows at start and every six hours, and stops cleanly on SIGINT or SIGTERM. Logs are JSON lines on
standard error. `GET /healthz` answers `ok` and nothing else.

Under a service manager (systemd and the like), run it as a dedicated user, give it `MB_DATABASE`, `MB_MASTER_KEY`
(from the manager's secret store, not a world-readable unit file), `MB_PUBLIC_URL` and the rest of the
[settings](#settings-reference), and restart it on failure. The check starts it in the background.

<!-- check-guide -->
```sh
export MB_PUBLIC_URL=https://mirakl-bridge.example.com   # the address people use, behind your TLS proxy
export MB_LISTEN=127.0.0.1:8787                          # the proxy forwards to this
mirakl-bridge serve
```

From the same host, check it without an assistant. The `Host` header stands in for what your proxy forwards; a request
with another one is refused (`MB_HOST_REFUSED`, [section 11](#11-tls-and-reverse-proxy)).

<!-- check-guide -->
```sh
curl -fsS http://127.0.0.1:8787/healthz
echo
call() { # call <token> <tool> <json arguments>
  curl -sS "http://127.0.0.1:8787/w/harbor/mcp" -H "Host: mirakl-bridge.example.com" \
    -H "Authorization: Bearer $1" -H "Content-Type: application/json" -H "Accept: application/json, text/event-stream" \
    -d "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"tools/call\",\"params\":{\"name\":\"$2\",\"arguments\":$3}}"
}
call "$MIRAKL_BRIDGE_TOKEN" whoami '{}' | grep -c 'connection check ok' >/dev/null
call "$LINUS_TOKEN" get_shop '{"shop_id":2003}' | grep -c MB_SHOP_NOT_GRANTED >/dev/null
test "$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:8787/w/harbor/mcp -H 'Host: mirakl-bridge.example.com' -H "Authorization: Bearer ${MIRAKL_BRIDGE_TOKEN}x")" = 401
test "$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:8787/w/harbor/mcp -H 'Host: other.example.net')" = 421
```

## 9. Connect an assistant

Give each person their device token and their workspace address. The address is `MB_PUBLIC_URL` plus
`/w/<workspace>/mcp`. The token goes in an `Authorization: Bearer` header, which every MCP client that supports remote
(Streamable HTTP) servers can send. These are examples; the clients' own documentation is the reference for their
syntax, and none of this is run by the check.

Claude Code:

```sh
claude mcp add --transport http harbor https://mirakl-bridge.example.com/w/harbor/mcp \
  --header "Authorization: Bearer $MIRAKL_BRIDGE_TOKEN"
```

or in a project's `.mcp.json`, keeping the token in the environment (variable names that look like a cloud or Claude
credential are not expanded by Claude Code, so use a name of your own):

```json
{
  "mcpServers": {
    "harbor": {
      "type": "http",
      "url": "https://mirakl-bridge.example.com/w/harbor/mcp",
      "headers": { "Authorization": "Bearer ${MIRAKL_BRIDGE_TOKEN}" }
    }
  }
}
```

Other clients (Cursor, VS Code and others) take a URL and a headers object in their MCP configuration in the same way;
prefer the form that reads the token from an environment variable or a prompted input over writing it into a file. A
client that can only start local programs can use any stdio-to-HTTP bridge that sends a header; that is the client's
business, not this server's.

Then ask the assistant to run `whoami`: it names the workspace, the role and what the grant offers (including the shop
list, when there is one).

Clients that cannot take a header (claude.ai on the web, the Claude mobile apps, most IDEs) connect with OAuth instead:
the person adds the workspace address, signs in and approves on a consent page, and no token is pasted. It is on by
default once a sign-in provider is configured. See [Connecting with OAuth](oauth.md).

The Claude Code plugin in this repository starts the local stdio server, not a remote one.

## 10. Remote admin

The admin API lives on the same listener at `/admin/api/v1/…`, and the `admin` commands use it when `MB_ADMIN_URL` and
`MB_ADMIN_TOKEN` are both set. Run them from your own machine, not on the server. The address must be the server's
public one (`MB_PUBLIC_URL`): the Host check applies to the admin API too. The CLI refuses to send the token to a non-https
address (loopback excepted) and never follows a redirect; secrets (`credential add`) travel only in the request body, from
standard input or an environment variable. The check runs this against the local server.

<!-- check-guide -->
```sh
export MB_ADMIN_URL=https://mirakl-bridge.example.com   # https; http only for a loopback address
export MB_ADMIN_TOKEN="$OWNER_TOKEN"                    # the token `admin init` printed, or one from `admin token create --kind admin`
mirakl-bridge admin workspace list
mirakl-bridge admin token create --user ada@example.com --kind admin --name second-laptop --expires-days 7 --token-only >/dev/null
unset MB_ADMIN_URL MB_ADMIN_TOKEN   # back to the local database
```

An owner may create admin tokens for other owners and admins. Admin tokens last 30 days unless `--expires-days` says
otherwise; revoke one with `token revoke`. Because the admin API is on the public listener, **restrict it at the proxy** if you can (an IP allow list for
`/admin/`); the token is otherwise its only protection, with a limit on failed sign-ins per client address (the limit
needs `MB_TRUSTED_PROXIES` behind a proxy) and an audit row for them ([threat model T14](../THREAT_MODEL.md)).

## 11. TLS and reverse proxy

The server speaks plain HTTP. Put TLS in front of it and keep the listener on loopback (the default): see
[the link from the proxy to the server](#the-link-from-the-proxy-to-the-server). `MB_PUBLIC_URL` is the https address people use; it must be an origin without a path. It drives three things:

- **Host check.** A request whose `Host` is not the public URL's host is refused with 421 `MB_HOST_REFUSED`, before
  anything else; this is the defence against DNS rebinding. Your proxy must forward the original `Host` header (not the
  upstream's address). Only `/healthz` is exempt, so health checks can use the listener's address.
- **Origin check.** A request with an `Origin` header that is not the public origin is refused with 403
  `MB_ORIGIN_REFUSED`. Assistants and scripts send none; browsers do.
- **Security headers.** `Strict-Transport-Security` (one year, subdomains included) is sent when `MB_PUBLIC_URL` is
  https. `nosniff`, `no-referrer`, `Cache-Control: no-store` and a restrictive
  `Content-Security-Policy` go on every response. The panel's pages send their own stricter set (a policy without inline
  script or style, `Referrer-Policy: same-origin`, a Permissions-Policy).

`serve` warns at start when `MB_PUBLIC_URL` is `http://` and not loopback: device tokens would cross the network in clear
text. Never expose the plain-HTTP listener to the internet.

The panel lives on the same listener. Expose `/auth/`, `/account/` and `/assets/` to everyone who signs in, and `/admin/`
(the admin screens and the admin API) only to the people who administer; the paths are listed in the
[admin panel guide](admin-panel.md#10-reverse-proxies-and-which-paths-to-expose).

OAuth for MCP clients adds two more public prefixes, `/.well-known/` (the metadata documents) and `/oauth/` (the consent
page, the token and revocation endpoints). Pass them unchanged, keep them out of any sign-in gateway, and do not add CORS
headers for them: the server answers CORS itself. See [Connecting with OAuth](oauth.md#8-behind-a-reverse-proxy).

### TLS versions and ciphers

The proxy must accept **TLS 1.2 and TLS 1.3 only**. For TLS 1.2 offer only suites with forward secrecy and
authenticated encryption (ECDHE with AES-GCM or ChaCha20-Poly1305), as both examples do; the TLS 1.3 suites of nginx and
Caddy are all of that kind. nginx's own default cipher list is wider, so the example sets one. Renew the certificate
automatically.

### Plain http

API clients must get an **error** over http, not a redirect. A redirect hides the mistake: the client's token has already
crossed the network in clear, and the client keeps working, so nobody fixes it. Redirect only the pages people open in a
browser (`GET` of `/`, `/admin`, `/account`, `/auth`) and refuse everything else (`/w/`, `/oauth/`, `/.well-known/`,
`/admin/api/`), as both examples do.

The server helps when a proxy gets this wrong: with `MB_PUBLIC_URL` on https, a request from a proxy listed in
`MB_TRUSTED_PROXIES` that says `X-Forwarded-Proto: http` is refused with 421 `MB_HOST_REFUSED`, on every path but
`/healthz`, and the log says so once a minute ([ADR-0038](../adr/0038-plain-http-behind-a-trusted-proxy.md)). Without the
header, or without `MB_TRUSTED_PROXIES`, the server cannot tell and serves the request. So set both.

**Check this before you upgrade, and if clients use https and still get that error.** The error then means that some hop
reports its own connection instead of the client's. Known cases:

| Setup | What the server receives | Fix |
|---|---|---|
| Traefik behind a load balancer that ends TLS and reaches it over http | `http`: Traefik drops the header of a sender it does not trust | list the load balancer in the entry point's `forwardedHeaders.trustedIPs` |
| nginx with `X-Forwarded-Proto $scheme` behind another TLS proxy, a load balancer or `cloudflared` over http | `http` | `proxy_set_header X-Forwarded-Proto $http_x_forwarded_proto;`, only if nothing but that outer hop can reach nginx |
| Caddy without `trusted_proxies` behind another proxy, a load balancer or `cloudflared` over http | `http`: Caddy ignores the header of a sender it does not trust | list the outer hop in the `trusted_proxies` server option |
| A chain where each hop appends its own value | `https, http`: `http` anywhere counts | let the hop that ends TLS set the header and the others pass it on unchanged |

A proxy that can do neither may send no header (nginx: `proxy_set_header X-Forwarded-Proto "";`): the server then serves
the request and no longer checks.

**If the error was right, a token crossed the network in clear.** The server refuses before it reads the token, so its
own log cannot say which one. Look in the proxy's access log for the requests that came over http: the time, the client
address and the path (`/w/<workspace>/mcp`). Find whose assistant runs at that address and fix its URL to https, then
revoke that person's token (`mirakl-bridge admin token list --workspace <slug>`, `mirakl-bridge admin token revoke <id>`)
and issue a new one. If you cannot tell whose it was, revoke every token of the workspace.

### The link from the proxy to the server

That link is plain http and carries tokens and marketplace data. Keep it on **loopback**, or at least on one host (a
private container network of that host). If the proxy runs on another machine, the network between them must encrypt
(WireGuard, IPsec, a mesh with mutual TLS); a private network alone is not enough. Never publish the listener's port.

### Proxy examples

Both examples assume that the proxy itself ends TLS, with nothing that ends it in front. For other setups see
[plain http](#plain-http).

A reverse proxy needs: TLS as above, forwarding to the listener with `Host` preserved, response buffering off for
`/w/*/mcp` (answers can be server-sent event streams), a request timeout of at least 120 s (the server's own limit), and a
body limit of at least 1 MiB. `pnpm check:guide` does not run these two. They were tried by hand on 2026-12-24 with
nginx 1.29 and Caddy 2.10 and a test certificate: API paths over http answered 421 and were not redirected, pages
redirected, https worked, and TLS 1.1 was refused. Adapt them, do not paste blindly. With nginx, if other sites share the
address and port, nginx takes the protocols from the default server: set the same `ssl_protocols` there.

```nginx
# nginx: both blocks go inside http { }. Only browser pages are redirected to https; everything else is refused.
map "$request_method $uri" $mirakl_bridge_page {
    default                                    0;
    "~^\S+ /admin/api(/|$)"                    0;
    "~^(GET|HEAD) /$"                          1;
    "~^(GET|HEAD) /(admin|account|auth)(/|$)"  1;
}

server {
    listen 80;
    server_name mirakl-bridge.example.com;
    default_type application/json;
    if ($mirakl_bridge_page) { return 308 https://mirakl-bridge.example.com$request_uri; }
    location / {
        return 421 '{"error":{"code":"MB_HOST_REFUSED","message":"This server only answers over https.","hint":"Use the https address. A token sent over http should be revoked and replaced."}}';
    }
}

server {
    listen 443 ssl;
    server_name mirakl-bridge.example.com;
    ssl_certificate     /etc/nginx/tls/fullchain.pem;
    ssl_certificate_key /etc/nginx/tls/privkey.pem;
    ssl_protocols TLSv1.2 TLSv1.3;
    ssl_ciphers ECDHE-ECDSA-AES128-GCM-SHA256:ECDHE-RSA-AES128-GCM-SHA256:ECDHE-ECDSA-AES256-GCM-SHA384:ECDHE-RSA-AES256-GCM-SHA384:ECDHE-ECDSA-CHACHA20-POLY1305:ECDHE-RSA-CHACHA20-POLY1305;

    location / {
        proxy_pass http://127.0.0.1:8787;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_buffering off;
        proxy_read_timeout 130s;
        client_max_body_size 1m;
    }
}
```

```caddyfile
# Caddy gets and renews the certificate itself, forwards Host and sets X-Forwarded-For and X-Forwarded-Proto.
mirakl-bridge.example.com {
    tls {
        protocols tls1.2 tls1.3
        ciphers TLS_ECDHE_ECDSA_WITH_AES_128_GCM_SHA256 TLS_ECDHE_RSA_WITH_AES_128_GCM_SHA256 TLS_ECDHE_ECDSA_WITH_AES_256_GCM_SHA384 TLS_ECDHE_RSA_WITH_AES_256_GCM_SHA384 TLS_ECDHE_ECDSA_WITH_CHACHA20_POLY1305_SHA256 TLS_ECDHE_RSA_WITH_CHACHA20_POLY1305_SHA256
    }
    reverse_proxy 127.0.0.1:8787 {
        flush_interval -1
    }
}

# Written out, so that Caddy does not redirect every path: only browser pages go to https, everything else is refused.
http://mirakl-bridge.example.com {
    @page {
        method GET HEAD
        path / /auth/* /account /account/* /admin /admin/*
        not path /admin/api /admin/api/*
    }
    handle @page {
        redir https://mirakl-bridge.example.com{uri} 308
    }
    handle {
        header Content-Type application/json
        respond `{"error":{"code":"MB_HOST_REFUSED","message":"This server only answers over https.","hint":"Use the https address. A token sent over http should be revoked and replaced."}}` 421
    }
}
```

Both forward from the same host, so the server sees them on loopback: set `MB_TRUSTED_PROXIES=127.0.0.1` (or `::1`, or
the proxy's exact address as the server sees it, for example the gateway of a container network).

**Client addresses behind a proxy (`MB_TRUSTED_PROXIES`).** The server limits repeated authentication failures per
client address. By default that address is the connection's, and `X-Forwarded-For` (a header the caller could forge) is
ignored. Behind a proxy every connection comes from the proxy, so, without help, 30 failed attempts in a minute from
anyone would block everyone. So the server does **not** block on an address that is loopback or private while
`MB_TRUSTED_PROXIES` is empty (nobody can be told apart; the refusals are only throttled in the audit log), and you tell
it which proxies to believe:

```sh
export MB_TRUSTED_PROXIES=127.0.0.1,::1   # the exact addresses of YOUR reverse proxy
```

Name the proxy's own address. The setting takes CIDR ranges too, but everything in a listed range is believed: a whole
private range lets any machine or container in it choose the client address it reports.

When a connection comes from one of those addresses, the client is the first address of `X-Forwarded-For`, read from the
right, that is not itself a trusted proxy. A header on a connection from any other address is ignored, so a caller
cannot pick its own address. A missing or malformed header means "no address" (no blocking). Make your proxy
**overwrite or append to** `X-Forwarded-For` (the nginx example below uses `$proxy_add_x_forwarded_for`; Caddy does it by
default) and never forward a client's header unchanged from outside your network. A bad entry in the setting stops the
server at start.

## 12. Limits and what a 429 means

| Limit | Default | Where it applies |
|---|---|---|
| MCP requests per person | 300 per minute | across all that person's devices |
| MCP requests per device token | 120 per minute | one token |
| Admin requests per admin token | 120 per minute | the admin API |
| Authentication failures per client address | 30 per minute | refused, then every request from that address for the rest of the window (see `MB_TRUSTED_PROXIES`; not applied to shared loopback/private addresses) |
| Pass-through requests per person | as the person limit | per person and workspace, not per key |
| Request body | 1 MiB | MCP and admin |
| Request time | 120 s | one HTTP request |
| Upstream requests in flight per Mirakl credential | `MB_CONCURRENCY` (3) | across everyone using that credential, and across server processes |
| Upstream requests per operation per credential | 60 per minute | same |
| Upstream pause after a Mirakl 429 | `Retry-After`, at most 10 s | the whole credential pauses |
| Upstream requests in one tool call | `MB_CALL_BUDGET` (20) | one call |

A **429 with code `MB_RATE_LIMITED`** is this server saying no, and it always says which limit (`limit`: `device`,
`person`, `authentication`) and when to retry (`Retry-After`). The others are not HTTP errors but tool results with the
same code: `MB_RATE_LIMITED` with `limit` `concurrency`, `pacing` or `backoff` means the **Mirakl credential's** shared
limit is used up by everyone who shares it (or Mirakl itself answered 429 and the server is pausing); `unavailable` means
the server could not check its shared limits and held the request back (a storage problem: see the server log). All are
safe to retry after the stated time. Limits are in the database, so they hold when several processes share it. A team
that shares one credential also shares its Mirakl allowance: one busy person can slow the others down, which is why the
per-person limit exists. The credential's allowance is shared fairly: one person cannot use more than their share of it
while others are waiting. Pass-through limits count per person, not per key, so presenting several keys does not
multiply an allowance. A JSON-RPC batch (an array in one request) is refused on the MCP endpoint: send one request per
call.

There is no setting for these limits in this version (they are built-in defaults); `MB_CONCURRENCY`, `MB_CALL_BUDGET`
and the `MB_LIMITS_*` values apply as for the local mode.

`MB_CACHE=true` turns on the [query cache](configuration.md#query-cache) (off by default): people who use one stored
credential then share its cached reference data, catalog model and shop list, each still limited to their grant.

### Public tool catalogue

`MB_PUBLIC_CATALOGUE=true` adds one endpoint, `/catalogue/mcp`, that needs **no token** and only lists: the read tools of
the default groups, their prompts and the static references ([ADR-0032](../adr/0032-public-tool-catalogue.md)). It is
for registries and directories that index a server by asking it for its tools. Every call is refused with a text that
says how to connect. It holds no workspace, instance or credential information, asks Mirakl nothing and queries no
database beyond the start. It does show anyone who can reach it that this is mirakl-bridge, and which release. It takes
60 requests per address and 600 in total per minute, per server process. Behind a reverse proxy, set
`MB_TRUSTED_PROXIES`, or clients are not told apart: a proxy on a loopback or private address leaves only the total,
and one on a public address shares a single 60. Put the proxy's own rate limit in front of it too. Leave it off (the
default) unless you want the server indexed: the path then answers like any unknown one.

## 13. Audit

Every tool call and every change made through the admin API leaves a row. So do refusals, but throttled ones: a refused
sign-in or limit, and a refused role check or CSRF token of a signed-in person (at most one row per person, action and
minute; a wrong CSRF token on the first-owner form leaves none). A row says
who (user and token ids), what (tool or admin action, target id), when, the outcome (`ok`, `error`, `refused`), the error
code, how many upstream requests it made and how long it took. **Never** an argument value, a response, a key, a token or
a client address ([logging inventory](../security/logging.md)). Admin changes are written in the same transaction as
the change: if the audit row cannot be written, the change is not made.

The table is on the server's machine and whoever can write the database can change it. Set `MB_AUDIT_LOG=true` to have
every row written to standard error too, as one JSON line with `"msg":"audit"`, whatever `MB_LOG_LEVEL` says, and let your
log system keep that second copy ([ADR-0040](../adr/0040-audit-log-copy-and-integrity.md)). The lines carry no sequence
number, so a gap in the copy does not show by itself. A local `admin` command prints the lines of its rows to its own
terminal, not to the service's log collector: capture that output too if the copy must be complete.

A refusal also leaves a `warn` line in the process log: a wrong `Host` or `Origin` (nothing of the request), and a
refused role, CSRF token or admin token of a known person. A repeated line is written once a minute, and the next one
says in `suppressed` how many were held back.

<!-- check-guide -->
```sh
mirakl-bridge admin audit list --limit 10
mirakl-bridge admin audit list --workspace harbor --since 2020-01-01 --limit 5
```

Rows older than `MB_AUDIT_RETENTION_DAYS` (default 90, at most 3650) are deleted when `serve` starts and every six hours.
Owners can purge by hand; the purge leaves a row of its own first. Keep the retention as short as your own obligations
allow, and export what you must keep elsewhere before it goes (`audit list --json`).

<!-- check-guide -->
```sh
mirakl-bridge admin audit purge
```

The panel's Audit page filters the same rows and exports them as CSV:

![The Audit page](img/panel/audit.png)

## 14. Backups and restore

The database holds everything: users, instances, sealed credentials, workspaces, grants, token hashes and the audit log.
**A backup is sensitive** (it lists who can reach what, and holds the sealed credentials), but it cannot be opened without
the master key. So:

- store the master key **somewhere else** than the backups, with its own access control and its own backup;
- back up the database regularly and test a restore;
- losing the master key loses every stored Mirakl secret (you would re-enter them with `credential rotate-secret`);
  losing the database loses the configuration.

SQLite runs in WAL mode, so copy the file when the server is stopped, or use SQLite's own online backup, which is safe
while it runs (`sqlite3` is a separate tool, so this block is not run by the check):

```sh
sqlite3 "$MB_DATABASE" ".backup '/backups/bridge-$(date +%F).db'"
```

The check does the cold copy: stop the server, copy, start it again.

<!-- check-guide -->
```sh
# Stop the server (Ctrl-C, or your service manager's stop), then copy the file:
mkdir -p backups
BACKUP="backups/bridge-$(date +%F).db"
cp "$MB_DATABASE" "$BACKUP"
chmod 600 "$BACKUP"
mirakl-bridge serve
```

To restore, stop the server, put the file back at `MB_DATABASE` (with the same private mode), start with the master key
the backup was made under (and `MB_MASTER_KEY_PREVIOUS` if a rotation had not finished), and run `credential validate`.
A restore resurrects tokens, grants and users as they were: revoke what has since been revoked, and remember audit rows
after the backup are gone.

<!-- check-guide -->
```sh
# Stop the server, restore, start it again:
cp "$BACKUP" "$MB_DATABASE"
mirakl-bridge serve
mirakl-bridge admin credential validate operator
```

### Configuration files

A configuration file holds the **instances, shared credentials, workspaces (switches, groups, quotas) and grants**, for
another deployment, a staging server or a second backup. It can be imported into a server that already has data. It
never holds people, sign-in identities, sessions, tokens, OAuth clients, the audit log, pending writes, usage counters or
anyone's personal key.

| You want | Use |
|---|---|
| to restore this server as it was | the database backup above |
| to move everything to a Cloudflare Worker (an empty D1) | `admin export` and `admin import-sql` ([cloudflare.md](cloudflare.md)) |
| to copy the configuration into another, possibly used, `serve` database | `admin config export` and `admin config import` |

Both commands work on the local database only (`MB_DATABASE` and `MB_MASTER_KEY`), not on a remote server or a Worker.
The file is our own versioned JSON, at most 5 MiB; `import` refuses anything else.

<!-- check-guide -->
```sh
mkdir -p backups
mirakl-bridge admin config export --out "backups/config-$(date +%F).json"
mirakl-bridge admin config import --in "backups/config-$(date +%F).json"   # a dry run: nothing changes
```

By default the file holds **no secrets**. With them, each Mirakl key is sealed under a passphrase of at least 15
characters, which is typed at a hidden prompt (`--passphrase-stdin`) or read from an environment variable
(`--passphrase-env NAME`), never written on the command line. The target server seals them again under its own master
key. A forgotten passphrase cannot be recovered.

```sh
mirakl-bridge admin config export --out config.json --include-secrets --passphrase-stdin
# on the target server:
mirakl-bridge admin config import --in config.json --passphrase-stdin            # review the list
mirakl-bridge admin config import --in config.json --passphrase-stdin --apply    # make the changes
```

- **Records are matched by name** (instance and credential names, workspace slugs, a person's email). What exists is left
  alone; `--update` changes it. An instance's addresses, and a workspace's instance, credential, mode and role, never
  change by import.
- **People are not created.** A grant for an email the target does not have is skipped and listed: add the person, then
  import again.
- **Without secrets**, a credential the target lacks is skipped with its stored workspaces: add it with
  `admin credential add`, then import again (with `--allow-wider-access`, as those workspaces then use a key the server
  has).
- **The dry run shows everything:** each new record with its values, and old and new for each change. Read it.
- **Switches** (writes, customer data, accounting, client approval) that the file would turn on are listed, and applied
  only with `--allow-switches`.
- **Wider access** is listed too and applied only with `--allow-wider-access`: more groups or shops, a higher or removed
  quota, a new workspace on a key this server already has, and a new grant for all shops or on an existing workspace with
  a stored key. So adding the missing person and importing again usually needs this flag.
- **All or nothing**, and audited. If a record changes while the import runs, nothing is applied: run it again. Imported keys are not tried against their instance: run `admin credential validate`.
- A file without a passphrase is not authenticated. Treat every configuration file as sensitive, and read the dry run of
  a file you did not write yourself.

## 15. Master-key rotation

Rotate the master key on a schedule you set, and at once if it may have been exposed. The credentials' own secrets are
not changed: their data keys are re-wrapped under the new master key. The order keeps the server working throughout:

1. Generate a new key with the next version number.
2. Give the server the new key as `MB_MASTER_KEY` and the old one as `MB_MASTER_KEY_PREVIOUS`, and restart it. It can now
   open secrets wrapped under either.
3. Run `admin key rotate`. It re-wraps every stored secret under the new key, in small steps; if it stops, run it
   again and it continues. (A server that still has only the old key cannot open the secrets already re-wrapped, so do
   step 2 first.)
4. Remove `MB_MASTER_KEY_PREVIOUS` and restart the server (it verifies every secret opens with the keys it has).
5. Destroy the old key, and the backups made before the rotation if they should no longer be readable.

If the old key was **compromised**, re-wrapping is not enough on its own: an attacker holding the old key and an old copy
of the database can still open what that copy held. Replace the Mirakl keys themselves (`credential rotate-secret`) and
revoke the tokens.

<!-- check-guide -->
```sh
export MB_MASTER_KEY_PREVIOUS="$MB_MASTER_KEY"
export MB_MASTER_KEY="$(mirakl-bridge admin key generate --version 2)"
mirakl-bridge serve   # restarted with both keys
mirakl-bridge admin key rotate
unset MB_MASTER_KEY_PREVIOUS
mirakl-bridge serve   # restarted with the new key alone
mirakl-bridge admin credential validate operator
```

## 16. Upgrades

1. Read the release notes for the version.
2. **Back up the database** ([section 14](#14-backups-and-restore)).
3. Install the new version and restart. The server applies pending schema migrations at start; they run once, forward
   only, and several processes starting together are safe.
4. Check `GET /healthz` and run `whoami` from an assistant.

Migrations cannot be undone: an older server refuses a database written by a newer one ("the database schema is newer than
this server understands"). To go back, restore the backup taken in step 2 and install the older version. Keep the master
key and the settings unchanged across an upgrade unless the notes say otherwise.

## 17. Troubleshooting

Start with the server log (JSON lines on standard error; it never holds a key or a token) and `GET /healthz`. Client
errors arrive as `{"error":{"code","message","hint"}}`.

### The server will not start

| Message says | Cause and fix |
|---|---|
| `MB_MASTER_KEY is not set` / `is malformed` | Set `MB_MASTER_KEY` to `v<N>:` plus 43 base64url characters; `admin key generate` makes one. |
| A stored secret "cannot be opened" | Wrong master key for this database, or a record was altered. Use the key it was sealed with (and `MB_MASTER_KEY_PREVIOUS` while a rotation is unfinished), or restore a backup. |
| `MB_DATABASE cannot be opened` | The path, its directory or its permissions: the server's user must read and write it. |
| "the database could not be opened or migrated" | The file is not this server's database, or was written by a newer version. |
| `Refusing to start: … stored instance(s) break this server's URL policy` | The lines name the instance and the rule. Restore the setting (`MB_ALLOWED_INSTANCE_DOMAINS`, `MB_ALLOW_PRIVATE_ADDRESSES`) or remove the instance. |
| `Cannot listen on …` | `MB_LISTEN` is in use or not an address of this host. |
| An unknown `MB_*` name | The list of valid names is printed; a name of the local mode (`MB_URL`, `MB_API_KEY`) is not valid here, because a team server never takes a credential from its environment. |

### HTTP errors (the MCP endpoints and the admin API)

| Status and code | Meaning | What to do |
|---|---|---|
| 401 `MB_UNAUTHENTICATED` | The same answer for every authentication failure (an OAuth access token that is expired, revoked or for another workspace included; while OAuth is served the response also carries a `WWW-Authenticate` header that tells a client where to start): no or malformed `Authorization` header, an unknown, revoked or expired token, a token for another workspace, a disabled user, no grant, or (pass-through) a missing or malformed key. The response never says which. | Check the token and the workspace in the URL. `admin token list` shows expiry and revocation; `admin grant list` shows grants; `admin user show` shows whether the user is disabled. Make a new token. For the admin API the token must be an admin token (`mba_…`) of an owner or admin. |
| 403 `MB_FORBIDDEN` | Admin API: your role does not allow this (owners only: instances, credentials, admins, device tokens for other people, the two data switches, audit purge). | Ask an owner. |
| 403 `MB_ORIGIN_REFUSED` | The request carried an `Origin` header that is not `MB_PUBLIC_URL`. | Call from a client that sends none, not from a web page. |
| 409 `MB_CONFLICT` | Admin API: a duplicate name, a record still in use, the last owner, or the limit of 10 live tokens. | Read the hint; revoke an old token. |
| 413 `MB_PAYLOAD_TOO_LARGE` | The body is over 1 MiB. | Send less. |
| 415 `MB_UNSUPPORTED_MEDIA_TYPE` | The admin API takes `application/json` only. | Set `Content-Type: application/json`. |
| 421 `MB_HOST_REFUSED` | The `Host` header is not the host of `MB_PUBLIC_URL`. Or ("only answers over https") a trusted proxy said the request came over http. | Use the published address; make the proxy forward `Host`; fix `MB_PUBLIC_URL`. For http: use https, or fix the proxy's `X-Forwarded-Proto` ([plain http](#plain-http)). |
| 429 `MB_RATE_LIMITED` | Over a limit of this server (`limit`: `device`, `person`, `authentication`, or an admin token). | Wait `Retry-After` seconds ([section 12](#12-limits-and-what-a-429-means)). |
| 400 `MB_PASS_THROUGH_NOT_ALLOWED` | `X-Mirakl-Authorization` was sent to a workspace that stores its credential. | Remove the header. |
| 400 `MB_INPUT_INVALID` / 422 | Admin API: a field is missing or wrong; the message names it. | Fix the field. |
| 404 `MB_NOT_FOUND` | Unknown path, or (admin API) no record with that id. Besides `/healthz`, `/w/<slug>/mcp` and `/admin/api/v1/…`, only the panel's paths exist (`/`, `/auth/…`, `/account/…`, `/admin/…`, `/assets/…`) and, while OAuth is served, `/.well-known/oauth-…` and `/oauth/…`. | Check the URL. If it is an OAuth path, OAuth is off or no sign-in provider is enabled ([Connecting with OAuth](oauth.md#11-troubleshooting)). |
| 500 `MB_INTERNAL` | A bug or a database fault; the admin API gives a reference to find in the log. | Read the log; report it. |
| 502 `MB_RESPONSE_TOO_LARGE` | The answer was larger than `MB_LIMITS_RESPONSE_BYTES`; nothing was sent. | Ask a narrower question. |
| 503 `MB_WORKSPACE_UNAVAILABLE` | The workspace cannot be served: pass-through is off (`MB_PASS_THROUGH`), its instance is outside the policy, its secret cannot be opened (wrong master key), or the grant is inconsistent. | The log line "workspace cannot be served" names the reason code. |
| 503 `MB_SERVER_BUSY` | The database could not answer a check the request needs, so it was refused (fail closed). | Retry after the `Retry-After` seconds; check the disk and the database. |
| 504 `MB_REQUEST_TIMEOUT` | The request took longer than 120 s. | Ask for less. |

### Tool results

Tool errors come back as results, with the code first. Those specific to the team server:

| Code | Meaning | What to do |
|---|---|---|
| `MB_SHOP_NOT_GRANTED` | The request names a shop outside the person's shop list. Nothing was sent to Mirakl. | Ask for a shop on the list, or have an admin change the grant (`grant update --shop-ids …`). |
| `MB_RATE_LIMITED` | A limit of this server, with its name and when to retry. For `concurrency`, `pacing` and `backoff` the limit is the Mirakl credential's, shared by everyone using it. | Retry after the time given. If it is constant, ask fewer or narrower questions, or use another credential for the busy team. |
| `MB_NOT_FOUND` for a record that exists | With a shop list, a record of another shop answers exactly like a missing one. | Check the grant's shops. |
| A tool is not offered | It needs a group the workspace or the grant lacks, or `accounting` is off, or the grant has a shop list and the tool cannot be narrowed, or its cost is above `MB_CALL_BUDGET`. | `whoami` lists what the grant offers; adjust the grant. |

The Mirakl-side codes (`MB_UPSTREAM_AUTH`, `MB_UPSTREAM_FORBIDDEN`, …) are the same as in the local mode:
[troubleshooting](troubleshooting.md). A credential that stops working shows `MB_UPSTREAM_AUTH`; `credential validate`
re-tests it and `credential rotate-secret` replaces it.

## Docker

The image `ghcr.io/mhidalgo-lab/mirakl-bridge` runs `mirakl-bridge serve` on a distroless Node 24 base, as the
non-root user 65532, with nothing writable except the `/data` volume (the SQLite database and its `-wal` and `-shm`
files), so it runs with `--read-only`. Nothing secret is baked in: the master key and the public URL come from the
environment. Inside the container the server listens on `0.0.0.0:8787` (`MB_LISTEN`) and the database is
`/data/mirakl-bridge.db` (`MB_DATABASE`). The commands below are not run by `pnpm check:guide`; the image has its own
check, `pnpm smoke:docker`.

Keep the settings in an env file outside version control (`mirakl-bridge.env`, mode 600):

```sh
MB_MASTER_KEY=v1:<generated below>
MB_PUBLIC_URL=https://mirakl-bridge.example.com
```

Generate the key, set up the database on a named volume, and run the server (`docker run --rm -it` for the `admin`
commands, because the entrypoint is the CLI and your arguments replace `serve`):

```sh
docker volume create mirakl-bridge-data
docker run --rm ghcr.io/mhidalgo-lab/mirakl-bridge admin key generate     # put the printed key in the env file
docker run --rm -it --read-only --env-file mirakl-bridge.env -v mirakl-bridge-data:/data \
  ghcr.io/mhidalgo-lab/mirakl-bridge admin init --name "Ada Owner" --email ada@example.com
docker run --rm -it --read-only --env-file mirakl-bridge.env -v mirakl-bridge-data:/data \
  ghcr.io/mhidalgo-lab/mirakl-bridge admin instance add --name harbor --url https://<your-instance>.mirakl.net

docker run -d --name mirakl-bridge --restart unless-stopped \
  --read-only --cap-drop ALL --security-opt no-new-privileges \
  --env-file mirakl-bridge.env -v mirakl-bridge-data:/data \
  -p 127.0.0.1:8787:8787 \
  ghcr.io/mhidalgo-lab/mirakl-bridge
```

Notes:

- Every `admin` command of the guide works the same way: `docker run --rm -it --read-only --env-file mirakl-bridge.env
  -v mirakl-bridge-data:/data ghcr.io/mhidalgo-lab/mirakl-bridge admin <command>`. Pass a Mirakl secret with
  `--secret-stdin` (add `-i`, then type or pipe it) or `-e NAME` with `--secret-env NAME`, never as an argument.
  `admin` against the running server's volume is safe: it is the same database, with WAL.
- Publish the port on loopback (as above) and put the TLS proxy in front of it. Publishing `-p 8787:8787` exposes
  plain HTTP on every interface.
- A named volume gets the right owner. For a bind mount, make the directory writable by uid 65532
  (`sudo chown 65532:65532 /srv/mirakl-bridge`).
- `docker ps` shows `healthy` once `GET /healthz` answers; the check runs inside the container with Node itself.
- Back up the volume (or the database file after `sqlite3 ... ".backup"`), and the master key separately.
- Update by pulling the new tag and recreating the container; the database is migrated forward at start.
- Verify an image before running it. From 0.8.1 the image is built for `linux/amd64` and `linux/arm64`, signed with
  Sigstore (keyless) by the release workflow the bridge servers share, `mhidalgo-lab/bridge-release`, and carries SLSA
  provenance and an SBOM as attestations.

```sh
cosign verify ghcr.io/mhidalgo-lab/mirakl-bridge:<version> \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com \
  --certificate-identity-regexp '^https://github\.com/mhidalgo-lab/bridge-release/\.github/workflows/release\.yml@' \
  --certificate-github-workflow-repository mhidalgo-lab/mirakl-bridge
gh attestation verify oci://ghcr.io/mhidalgo-lab/mirakl-bridge:<version> --repo mhidalgo-lab/mirakl-bridge \
  --signer-workflow mhidalgo-lab/bridge-release/.github/workflows/release.yml
```

Images up to 0.8.0 are `linux/amd64` only and were signed by this repository's own workflow: verify them with
`--certificate-identity https://github.com/mhidalgo-lab/mirakl-bridge/.github/workflows/docker.yml@refs/heads/main`
instead of the last two `cosign` options, and skip `gh attestation verify` (they have no GitHub attestation). There is
no image for 0.1.0, 0.2.0, 0.6.0 or 0.7.0.

These two commands check who signed. Pin the digest (`...mirakl-bridge@sha256:...`) in production. Every check,
including the source commit,, the SBOM and the npm package, is
in [verify a release](verify-release.md).

## Settings reference

| Variable | Meaning | Default |
|---|---|---|
| `MB_DATABASE` | SQLite file | required |
| `MB_MASTER_KEY` | `v<N>:<43 base64url characters>` | required |
| `MB_MASTER_KEY_PREVIOUS` | older keys, comma-separated, while rotating | none |
| `MB_PUBLIC_URL` | the address people use (an origin, no path); drives Host and Origin checks and HSTS | required for `serve` |
| `MB_LISTEN` | `host:port` to listen on | `127.0.0.1:8787` |
| `MB_ALLOWED_INSTANCE_DOMAINS` | custom instance domains besides `*.mirakl.net` | none |
| `MB_ALLOW_PRIVATE_ADDRESSES` | allow instances on private addresses (also turns off the DNS re-check below) | `false` |
| `MB_TRUSTED_PROXIES` | IPs or CIDR ranges of your reverse proxies, whose `X-Forwarded-For` and `X-Forwarded-Proto` are believed | none |
| `MB_AUDIT_RETENTION_DAYS` | audit rows older than this are purged | `90` |
| `MB_AUDIT_LOG` | `true` also writes every audit row as a log line on standard error ([audit](#13-audit)) | `false` |
| `MB_PASS_THROUGH` | serve pass-through workspaces | `false` |
| `MB_ADMIN_URL`, `MB_ADMIN_TOKEN` | remote target of `admin` commands | none |
| `MB_GOOGLE_CLIENT_ID`, `MB_GOOGLE_CLIENT_SECRET`, `MB_GOOGLE_HOSTED_DOMAIN` | Google sign-in for the panel, optionally only one Workspace domain | off |
| `MB_GITHUB_CLIENT_ID`, `MB_GITHUB_CLIENT_SECRET` | GitHub sign-in | off |
| `MB_OIDC_ISSUER`, `MB_OIDC_CLIENT_ID`, `MB_OIDC_CLIENT_SECRET`, `MB_OIDC_LABEL`, `MB_OIDC_SCOPES` | generic OpenID Connect sign-in (label and scopes optional) | off |
| `MB_CF_ACCESS_TEAM`, `MB_CF_ACCESS_AUD` | Cloudflare Access sign-in | off |
| `MB_LOGIN_ALLOW_DOMAINS` | email domains whose verified sign-ins become members automatically | none |
| `MB_SESSION_IDLE_MINUTES`, `MB_SESSION_MAX_HOURS` | panel session limits | `30`, `12` |
| `MB_REAUTH_REQUIRE_PROOF`, `MB_LOGIN_REQUIRE_AMR`, `MB_LOGIN_REQUIRE_ACR` | stricter sign-in ([admin panel guide](admin-panel.md#stricter-settings)) | off |
| `MB_BACKOFFICE_LINKS` | back-office path templates by role, for every workspace ([form and rules](configuration.md#back-office-links)) | none |
| `MB_OAUTH` | `true` turns OAuth for MCP clients on (served only with at least one sign-in provider) | `false` |
| `MB_OAUTH_CLIENT_HOSTS` | host names whose apps may identify themselves by address (`*.example.com` allowed); others are refused | any public host |
| `MB_TASKS` | `true` offers MCP Tasks for the export and report tools (experimental, [ADR-0030](../adr/0030-mcp-tasks.md)) | `false` |
| `MB_WRITES` | `true` lets the deployment offer write tools at all (experimental, [ADR-0024](../adr/0024-opt-in-writes.md)); no write tool is served unless the workspace, the grant and the device token allow it too | `false` |
| `MB_WRITES_EXPERIMENTAL` | `true` accepts that writes are unverified on a real Mirakl instance; needed besides `MB_WRITES` while they are | `false` |
| `MB_WRITE_LIMIT_GRANT` | approved writes per grant and day (1 to 1000) | `20` |
| `MB_WRITE_LIMIT_DEPLOYMENT` | approved writes per server and day (1 to 10000) | `200` |
| `MB_WRITE_PRICE_CHANGE_PCT` | a price change above this percentage needs its own confirmation (1 to 50) | `20` |
| `MB_WRITE_CARRIER_DOMAINS` | domains a tracking page set by a write may be on, subdomains included, comma-separated ([ADR-0036](../adr/0036-carrier-domain-allow-list.md)) | any |
| `MB_VIEWS` | `true` offers [views](configuration.md#views-mcp-apps) to clients that support MCP Apps over protocol revision 2026-07-28 | `false` |
| `MB_OUTPUT_SCHEMAS` | `true` sends the [output schema](configuration.md#output-schemas) of every tool in `tools/list`, in every workspace | `false` |
| `MB_OTEL` | `true` sends traces, metrics and logs about the server to your OTLP collector ([self-monitoring](observability.md)) | `false` |
| `MB_OTEL_ENDPOINT`, `MB_OTEL_HEADERS` | the collector (`https`, or `http` on loopback) and its headers (secrets) | none |
| `MB_OTEL_SIGNALS`, `MB_OTEL_TIMEOUT_MS`, `MB_OTEL_INTERVAL_MS`, `MB_OTEL_SERVICE_NAME` | which signals, export time limit and interval, service name | all, `5000`, `10000`, `mirakl-bridge` |
| `MB_PUBLIC_CATALOGUE` | `true` serves the [public tool catalogue](#public-tool-catalogue) at `/catalogue/mcp`, without authentication | `false` |

The sign-in settings are explained in the [admin panel guide](admin-panel.md#settings-reference), the OAuth settings in
[Connecting with OAuth](oauth.md#settings).

Writes stay off in every default configuration. Besides the two deployment switches above, a write tool is served only
when the workspace (`writes` and `writesExperimental`), the grant (`writes`) and the device token (`writes`) are on; a
person approves each change on the panel page `/account/approvals/<id>` (or in the client, when the workspace policy is
`client` and the client can ask). Approving needs a recent sign-in. Pending writes are deleted 24 hours after they end.

The limit and log settings of the local mode (`MB_CALL_BUDGET`, `MB_CONCURRENCY`, `MB_LIMITS_*`, `MB_LOG_LEVEL`) apply
too. An unknown `MB_*` name stops the command with the list of valid names. `MB_TEST_MODE` and `MB_TEST_ENDPOINT` exist
for tests only and make the server warn at start; never set them in production.
