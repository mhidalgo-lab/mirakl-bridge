# Configuration

Settings come from environment variables (one connection) or a YAML file (several named connections). Unknown `MB_*`
variables are rejected, so a typo fails loudly instead of being ignored.

## Environment variables

| Variable | Default | Meaning |
|---|---|---|
| `MB_URL` | (required) | Instance address, e.g. `https://your-marketplace.mirakl.net` (`/api` is added). Without it, or without any credential, the server starts in setup mode with only `whoami`. |
| `MB_API_KEY` | | A shop (seller) API key, or an existing operator API key with `MB_ROLE=operator` (Mirakl has deprecated operator keys; prefer `MB_TOKEN` or OAuth). Sent as the `Authorization` header. |
| `MB_TOKEN` | | An operator API token, sent as `Authorization: Bearer …`. |
| `MB_OAUTH_CLIENT_ID` / `MB_OAUTH_CLIENT_SECRET` | | An operator OAuth client (client credentials). The token is fetched and cached for you. |
| `MB_OAUTH_TOKEN_URL` | `https://auth.mirakl.net/oauth/token` | Token endpoint of the client's environment: `auth.mirakl.net` (production), `auth-preprod.mirakl.net`, `auth-dev.mirakl.net`, or `auth-test.mirakl.net`. Must be a `*.mirakl.net` https URL. |
| `MB_ROLE` | `seller` for an API key, `operator` otherwise | `operator` or `seller`. Decides which tools and filters are offered. |
| `MB_SHOP_ID` | | Seller users with several shops: the shop every call acts for. |
| `MB_LOCALE` | | Locale for labels, e.g. `en_US`, on APIs that accept one. |
| `MB_CUSTOMER_DATA` | `false` | `true` shows customer personal data (name, notification email, shipping address and phone) in `get_order` and `search_orders`. See below. |
| `MB_BACKOFFICE_LINKS` | none | Path templates that add [back-office links](#back-office-links) to single-record answers. |
| `MB_ACCOUNTING` | `false` | `true` allows the accounting tools (invoices and credit notes, read only) on this connection. See below. |
| `MB_WRITES` | `false` | `true` offers the experimental write tools on this connection. Needs `MB_WRITES_EXPERIMENTAL=true`. See "Writes (experimental)" below. |
| `MB_TASKS` | `false` | `true` offers experimental MCP Tasks. See "Tasks (experimental)" below. |
| `MB_WRITES_EXPERIMENTAL` | `false` | `true` accepts that write tools are experimental and unverified against a real marketplace. Without it, `MB_WRITES` (or `writes: true` in the file) stops the server at startup. |
| `MB_WRITE_LIMIT` | `20` | Approved writes per rolling day for this process (1 to 200). |
| `MB_WRITE_PRICE_CHANGE_PCT` | `20` | A price change above this percentage needs its own confirmation (1 to 50). |
| `MB_WRITE_CARRIER_DOMAINS` | any | Comma-separated domains a tracking page (`carrier_url` of `update_order_tracking`) may be on, subdomains included, e.g. `carrier.example,parcels.example` ([ADR-0036](../adr/0036-carrier-domain-allow-list.md)). No scheme, port, path or `*`. |
| `MB_TOOLS` | all | Comma-separated tool names to offer. |
| `MB_GROUPS` | `core,orders,offers,shops,catalog,imports,diagnostics,messages,reports` (plus `accounting` and `writes` when a connection turns them on) | Comma-separated tool groups to offer. `writes` cannot be listed here: it follows `MB_WRITES`. |
| `MB_CALL_BUDGET` | `20` | Most Mirakl requests one tool call may make (max 100). Tools that need more are hidden. |
| `MB_CONCURRENCY` | `3` | Parallel requests per credential (max 25). Keep it low: Mirakl limits call frequency per API. |
| `MB_CACHE` | `false` | `true` turns on the query cache. See "Query cache" below. |
| `MB_LIMITS_DEFAULT_ROWS` / `MB_LIMITS_MAX_ROWS` | `20` / `100` | Rows per call when `limit` is not given / at most. |
| `MB_LIMITS_RESPONSE_BYTES` | 4 MiB | Largest upstream response read. |
| `MB_LIMITS_TIMEOUT_MS` | `20000` | Per-request timeout. |
| `MB_LOG_LEVEL` | `info` | `debug`, `info`, `warn`, `error` (stderr). |
| `MB_VIEWS` | `false` | `true` offers interactive views to clients that support MCP Apps. See "Views (MCP Apps)" below. |
| `MB_OUTPUT_SCHEMAS` | `false` | `true` sends the output schema of every tool. See "Output schemas" below. |
| `MB_CONFIG` | | Path to a YAML file (below). |
| `MB_CONNECTION` | | With `MB_CONFIG`: which connection is the default. |
| `MB_OTEL` | `false` | `true` sends traces, metrics and logs about the server to your OTLP collector. Needs `MB_OTEL_ENDPOINT`. See [self-monitoring](observability.md). |
| `MB_OTEL_ENDPOINT`, `MB_OTEL_HEADERS`, `MB_OTEL_SIGNALS`, `MB_OTEL_TIMEOUT_MS`, `MB_OTEL_INTERVAL_MS`, `MB_OTEL_SERVICE_NAME` | | Where and how telemetry is sent; only used with `MB_OTEL=true`. |

Set exactly one credential: `MB_API_KEY`, `MB_TOKEN`, or the OAuth pair. `MB_TEST_ENDPOINT` exists for this project's
tests and only accepts a loopback URL.

**Two other `MB_OAUTH*` names belong to the team server, not to this mode.** `MB_OAUTH` and `MB_OAUTH_CLIENT_HOSTS`
control OAuth for MCP clients (people connecting claude.ai, the mobile apps and IDEs to a team server). They are
unrelated to the `MB_OAUTH_CLIENT_ID`, `MB_OAUTH_CLIENT_SECRET` and `MB_OAUTH_TOKEN_URL` above, which are the
operator's client credentials for Mirakl itself. The local stdio server rejects the two team-server names. See
[Connecting with OAuth](oauth.md#settings).

## Keys in the OS keychain

Instead of writing a key into your MCP client's configuration file, keep it in the macOS Keychain, the Windows
Credential Manager or the Linux Secret Service, and write only its name there (ADR-0027).

```sh
npx -y mirakl-bridge keychain store harbor-shop --url https://harbor-lane.mirakl.net   # asks for the key, hidden
npx -y mirakl-bridge keychain check harbor-shop                                        # never prints the key
npx -y mirakl-bridge keychain delete harbor-shop
```

Then, in the client's `env` block:

```json
{ "MB_URL": "https://harbor-lane.mirakl.net", "MB_API_KEY": "keychain:harbor-shop" }
```

- `--kind token` for `MB_TOKEN`; `--kind oauth-client-secret` for `MB_OAUTH_CLIENT_SECRET`, with `--token-url` when the
  token endpoint is not the production one. The client id stays in the configuration.
- In an `MB_CONFIG` file write `apiKey: keychain:harbor-shop` (also `token` and `oauth.clientSecret`), or put
  `keychain:harbor-shop` in the variable a `${NAME}` refers to.
- A stored key works only with the instance, kind and token URL it was stored for. A configuration that points anywhere
  else stops at startup, and so does a reference combined with `MB_TEST_ENDPOINT`. To move a key, store it again.
- The secret can be piped (`printf '%s\n' "$KEY" | mirakl-bridge keychain store ...`) or read from a variable
  (`--secret-env NAME`). It is never accepted on the command line. A secret of more than about 1,700 characters does not
  fit.
- What it protects: the key is no longer in a file that gets copied or committed. It does not protect against other
  programs running as you, which can ask the same store.

| System | Needs |
|---|---|
| macOS | Nothing. Over SSH run `security unlock-keychain` first. |
| Windows | Windows PowerShell (part of Windows), not restricted by policy. |
| Linux | `secret-tool` (`libsecret-tools` on Debian and Ubuntu) and a running keyring (GNOME Keyring, KWallet) on a D-Bus session. Headless servers, containers and most WSL setups have none: use variables there. |

## Several connections (YAML)

```yaml
# mirakl-bridge.yaml — no secrets in this file, only ${ENV} references
connections:
  operator:
    url: https://harbor-lane.mirakl.net
    oauth:
      clientId: harbor-lane-support
      clientSecret: ${HARBOR_OAUTH_SECRET}
  pine-and-pebble:
    url: https://harbor-lane.mirakl.net
    apiKey: ${PINE_PEBBLE_SHOP_KEY}
  lumen:
    url: https://harbor-lane.mirakl.net
    role: seller
    apiKey: ${LUMEN_SHOP_KEY}
    locale: en_US
    customerData: true   # this connection shows customer personal data
    accounting: true     # this connection may read invoices and credit notes
defaultConnection: operator
# optional
tools: [whoami, search_orders, get_order, diagnose_order]
groups: [core, orders, diagnostics]
callBudget: 20
```

Start with `MB_CONFIG=/path/mirakl-bridge.yaml` and the referenced variables set. Tools take `connection` to pick
one; `whoami` lists them. A literal secret in the file is refused (a `keychain:` name is not a secret), and `MB_URL`/credential variables cannot be mixed
with `MB_CONFIG`.

## Query cache

Off unless `MB_CACHE=true` ([ADR-0025](../adr/0025-query-cache.md)). It reuses, per credential, answers that change
rarely: platform reference data (10 minutes), hierarchies, attributes and value lists (5 minutes) and the shop list (2
minutes). Orders, offers, messages, customer data, imports, accounting and writes are never cached, and `whoami` and the
write tools always ask Mirakl.

A result that used cached data says so in a note, with the age of the oldest data, and in
`_meta["mirakl-bridge/result"].cache` (`hits`, `ageSeconds`). Cached data spends no call budget. There is no argument to
skip the cache: if someone is changing the catalog or shops and needs every read to be current, leave it off. A key
revoked in Mirakl can still be answered from the cache until the entry expires.

The same setting works on the team server. On a Worker behind a custom domain the cache is also shared between isolates
of one Cloudflare location through the Cache API; on a `workers.dev` address that API does nothing.

## Customer personal data

Orders carry customer names, addresses, phone numbers and a notification email. mirakl-bridge hides them unless
the connection turns them on (ADR-0013): `MB_CUSTOMER_DATA=true` in environment mode, `customerData: true` on a
connection in the YAML file (the environment variable is refused with `MB_CONFIG`). When on, `get_order` adds a
`customers` block and `search_orders` adds the customer id and name. `whoami` shows `customerData: shown` or
`hidden`.

Customer-written free text is covered too: with customer data off, `get_thread` and `list_threads` hide customer
names, message bodies and thread topics (messages written by the shop or the operator still show), and returns hide
their `description`. Hidden values read `(hidden: customer data off)`, and the answer says how to turn it on.
Attachment names, custom-field values and document file names stay visible.

Turn it on only where your organisation allows customer data to be sent to the AI assistant you use.

## Back-office links

`get_order`, `get_offer`, `get_shop` and `get_import_status` can add a link to the record in your Mirakl back office
([ADR-0026](../adr/0026-back-office-deep-links.md)). It is off until you give the paths: mirakl-bridge knows none,
because Mirakl does not document them publicly. Open the record in your own back office, copy the part of the address
after the host name, and put the placeholder where the id is. The paths below are made up to show the form:

```sh
MB_BACKOFFICE_LINKS='{"seller":{"order":"/your/order/page/{order_id}","offer":"/your/offer/page?id={offer_id}"}}'
```

Keys, per role (`operator`, `seller`): `order` (`{order_id}`), `offer` (`{offer_id}`), `shop` (`{shop_id}`),
`product_import` and `offer_import` (`{import_id}`). In `MB_CONFIG`, give a connection a `backofficeLinks` mapping with
those keys instead (the variable is refused there). A path starts with `/`, is at most 200 characters, and takes no
host, `//`, `..` or `%`. The link uses your instance's own host. The server never opens it and cannot tell whether it
is right, and every answer with a link says so.

## Accounting documents

Invoices and credit notes carry the amounts charged to shops, their payment state and billing identities. The
`accounting` tool group is off unless a connection turns it on (ADR-0017): `MB_ACCOUNTING=true` in environment
mode, `accounting: true` on a connection in the YAML file. The group is then offered, and its tools work only on
connections that turned it on. `whoami` shows `accounting: on` or `off`. Documents are listed, never downloaded,
and nothing related to payments is ever changed.

## Tasks (experimental)

With `MB_TASKS=true`, a client that supports the MCP Tasks extension (`io.modelcontextprotocol/tasks`, protocol
2026-07-28) gets `list_offers` and the four `report_*` tools as **tasks**: the call answers at once with a task id, and
the client polls `tasks/get` for a status message and, at the end, the result; `tasks/cancel` stops it. Other clients and
other tools work as before. The feature rests on an experimental SDK API and may change
([ADR-0030](../adr/0030-mcp-tasks.md)). There are no push notifications: clients poll.

At most 3 tasks run at once, each for at most 5 minutes; a result can be read for 15 minutes from the start of the task.
On stdio tasks end with the process.

## Writes (experimental)

Reading is the default and stays so. Opt-in writes (ADR-0024) are experimental: no write has been verified against a
real marketplace yet, and every write tool says so. They are off unless you set both `MB_WRITES=true` (or
`writes: true` on a connection in the YAML file) and the deployment-wide `MB_WRITES_EXPERIMENTAL=true`; asking for
writes without the second stops the server at startup. The `writes` group is then offered, and its tools work only
on connections that turned writes on. `whoami` shows `writes: on` or `off` per connection, and, when writes are on,
whether your client can show approvals and how many writes are left today.

Nothing is sent on the model's word alone. Each write is shown to you with the exact change, and you approve that
attempt in your client (MCP elicitation). A client that cannot show an approval makes the write tools refuse with
`MB_APPROVAL_UNAVAILABLE`. The approval covers one attempt of that exact change. At most `MB_WRITE_LIMIT` approved
writes are allowed per rolling day for the process, and every proposal, approval and outcome is logged to stderr
(names and ids, never values).

## Views (MCP Apps)

With `MB_VIEWS=true`, a client that declares the MCP Apps extension (`io.modelcontextprotocol/ui`) can show a view
next to three results: an order timeline (`get_order`), a shop health chart (`report_shop_health`) and an import
errors table (`report_import_triage`). The text the assistant gets is the same with or without views. A client that
does not declare the extension is served exactly as with the setting off.

A view draws the data of the result and nothing more: it makes no network request, calls no tool and opens no link
([ADR-0033](../adr/0033-mcp-apps-views.md)). Customer personal data is not drawn.

On a team server (`serve` or the Worker) only clients that speak protocol revision 2026-07-28 get views: an earlier
revision over stateless HTTP does not repeat what the client supports. Views have not been checked in a real client.

## Output schemas

With `MB_OUTPUT_SCHEMAS=true`, `tools/list` carries an `outputSchema` for each tool: the fields of its structured result
and their types. Turn it on for a program or client that reads them, for example to generate types or check results. It
is off by default because it makes the list about 70 % larger, and many clients put the list in the model's context in
every session. Results are the same either way ([ADR-0042](../adr/0042-output-schemas-setting.md)).

A client that checks results refuses one that does not match. The schemas allow unknown fields, so a newer server does
not break it. They have not been checked against a real marketplace: if such a client refuses a result, turn the setting
off and report it.

## Roles

| | operator | seller |
|---|---|---|
| Orders | all shops; filter by commercial id, shop, product SKU | own shop only |
| `list_shops` | yes | not offered |
| `get_shop` | any shop (`shop_id` required) | own shop |
| `list_accounting_documents` (needs accounting on) | all shops; filter by shop | own documents |
| Offers | all shops; filter by shop | own offers |
| Catalog model, reference data | yes | yes |
| Imports | all kinds, all shops | own product and offer imports |

## Checking a configuration

`npx -y mirakl-bridge doctor` loads the configuration, prints each connection (never the secret) and checks it with
one health call and one authenticated read.

Two more checks, each on its own:

```sh
npx -y mirakl-bridge doctor --clients
```

reads the configuration files of MCP clients in their usual places (and `.mcp.json`, `.vscode/`, `.cursor/`, `.codex/`,
`.devin/`, `.gemini/`, `.zed/` in the current folder) and reports, for the entries that run mirakl-bridge or point at a
team server: broken files, unknown or deprecated settings, conflicting settings, keys and tokens written in the file and
unsafe addresses. It only reads, uses no network and prints no value from a file. It exits 1 when it finds a problem.

```sh
DEVICE_TOKEN=... npx -y mirakl-bridge doctor --server https://<server>/w/<workspace>/mcp --secret-env DEVICE_TOKEN
```

reports the server's health, TLS, OAuth metadata, whether the device token works and how many tools it offers. Without
`--secret-env` (or `--secret-stdin`) only the server is checked. The token is never an argument, and no redirect is
followed. A workspace in pass-through mode also needs your Mirakl key, which `doctor` does not send.

## Characters a person cannot see

Text can carry characters that show as nothing: tag characters, variation selectors, zero-width and filler letters,
soft hyphens, direction controls (Unicode `Default_Ignorable_Code_Point`), U+FFF9 to U+FFFB and the blank braille
pattern U+2800. An assistant still reads them.

| Where | What happens |
|---|---|
| Text read from Mirakl | They are removed. |
| An approval, in the client or on the panel page | Each is written out, for example `<U+200B>`. |
| Text a write sends (reply, carrier name and address) | The call is refused. |

They are kept where ordinary text needs them: U+FE0E and U+FE0F straight after an emoji or in a keycap, U+200D inside
an emoji sequence, the three flags written with tag characters (England, Scotland, Wales), U+200C between two
Arabic-script letters (Persian, Urdu) and U+200C or U+200D next to an Indic virama. Variation selectors of CJK
ideographs and of Mongolian are not kept: a glyph variant chosen with one is shown in its default form and cannot be
sent by a write.

An approval also writes out, and a write also refuses, what has no settled look: other format characters (such as the
Arabic number sign U+0600), private-use characters, unassigned code points and noncharacters. Text read from Mirakl
keeps them. Which code points are unassigned follows the Unicode version of the runtime (Node or the Worker), so a very
new emoji can be refused until the runtime knows it. Every string argument of a write tool is checked, so an id or a
tracking number that contains a look-alike of the `untrusted-data` marker is refused too.
