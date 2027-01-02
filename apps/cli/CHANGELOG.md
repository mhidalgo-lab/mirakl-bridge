# mirakl-bridge

## 0.11.0

### Minor Changes

- aa4fd66: Security: an open project folder could run its own program with your Mirakl credentials. MCP clients start a server in
  the open project, and `npx` runs what that folder brings along (`node_modules/.bin`, `.npmrc`). The plugin now starts
  the server from its own folder, `config snippet` prints entries that start the installed program, and `doctor --clients`
  warns about npx. Only the entry for Claude Desktop with a team server still uses npx, for `mcp-remote`.
  
  **Change the entries you have by hand:** run `npm install -g mirakl-bridge`, then use `mirakl-bridge` as the command,
  without `npx`, `-y` and the package name in the arguments (or print the entry again with
  `mirakl-bridge config snippet <client>`). In Claude Code: `claude mcp remove mirakl`, then add it again.
  `mirakl-bridge doctor --clients` finds the entries that need it. Update the plugin to get its new start.
  
  With the plugin, a relative path in `MB_CONFIG` or `NODE_EXTRA_CA_CERTS` no longer points into the project: give an
  absolute path.

## 0.10.0

### Minor Changes

- d2add4b: `MB_OUTPUT_SCHEMAS=true` sends an output schema for every tool in `tools/list`, for clients and programs that read structured results. Off by default, because it makes the list about 70 % larger. Works on stdio, `serve` and the Worker.

### Patch Changes

- Dependency updates since 0.9.0:
  
  - `hono` 4.13.27 → 4.13.28
- e3f7646: Fixes in the read tools:
  
  - `report_orders_at_risk` also reads the newest orders waiting to ship, so orders due soon are no longer hidden behind a backlog of late ones. It says when more may be due than it counted. It now makes up to 5 Mirakl requests instead of 4.
  - `list_threads` and `report_what_changed` accept a date without a time in `updated_from` for message threads; Mirakl refused it.
  - Price imports with an operator credential need a shop: `list_product_imports`, `get_import_status` (new argument `shop_id`) and `report_import_triage` now ask for it instead of failing with an error from Mirakl.
  - In `search_orders`, `list_shipments` and `list_returns`, a date without a time in `created_to` or `updated_to` now includes that whole day, as in `list_accounting_documents`. Before, the day itself was left out and a search for a single day found nothing.
  - Every tool refuses a date that does not exist (month 13, 30 February) before any request.
  - `diagnose_order` no longer calls an order in `SHIPPING` paid, and marks a shipping deadline within 24 hours as `attention`, as `report_orders_at_risk` does.
  - `get_product_offers` counts a SKU given twice once.
  - Clearer answers: an unknown hierarchy code, rejected import lines without an error report, an instance that refuses `AUTO_INVOICE_V2`, and `limit` staying the same between pages.
- cc9860e: Admin panel: the "Create a device token" form lists the workspaces to choose from instead of asking for a slug, and says which field is wrong. When the person has no grant on the workspace, it says so and where to add one.
- f768916: `report_what_changed` no longer calls a count exact when some rows have no readable date. Offers, shops, imports and threads whose date is missing or unreadable are left out of the count, named in the coverage table, and the count is marked as a lower bound. With `updated_to` in the past a note says that records are placed by their last update.

## 0.9.0

### Minor Changes

- b8bb859: New setting `MB_WRITE_CARRIER_DOMAINS`: when set, the tracking page a write gives a customer must be on one of these
  domains or a subdomain (ADR-0036). Unset, nothing changes.
- 290ac21: `serve` now refuses plain http that your reverse proxy reports (ADR-0038). When `MB_PUBLIC_URL` is https, a request from
  an address in `MB_TRUSTED_PROXIES` with `X-Forwarded-Proto: http` gets 421 `MB_HOST_REFUSED` on every path but
  `/healthz`.
  
  **Before you upgrade, if you set `MB_TRUSTED_PROXIES`, check what your proxy sends in `X-Forwarded-Proto`.** It must be
  the scheme the client used (nginx: `proxy_set_header X-Forwarded-Proto $scheme;` on the server that ends TLS). These
  report `http` for https clients and would now refuse them:
  
  - Traefik behind a TLS load balancer without that balancer in `forwardedHeaders.trustedIPs`;
  - nginx with `$scheme` behind another TLS proxy, a load balancer or `cloudflared` over http;
  - Caddy without `trusted_proxies` behind another proxy, a load balancer or `cloudflared` over http;
  - a chain that appends values (`https, http`): `http` anywhere counts.
  
  The guide's "Plain http" section has the fix for each. No header changes nothing. The self-hosting guide has new nginx and Caddy examples and requires TLS 1.2 or later.
- 7d2e144: Claude Code plugin: the API key is now optional, so the plugin can be installed first and set up later. Without a key the server starts in setup mode and says what is missing. Two new skills help to set the plugin up and to choose one server when several are connected.
- 0a53881: Team server sign-in (ADR-0039). Owners can end every panel session at once (Users page, `admin session end-all`,
  `POST /admin/api/v1/sessions/end-all`). A Cloudflare Access re-authentication now needs a new Access login, not only a
  valid assertion.
  
  Check this before you upgrade, it can affect existing deployments: a generic OpenID Connect sign-in without `auth_time`
  no longer counts as recent (ask your provider to send it, or use `mirakl-bridge admin`); a Google project that sends
  `auth_time` now has an old Google login treated as old; and when Cloudflare Access reports no login time, sensitive
  actions are refused with a page and a reason in the log. Another site can no longer start a sign-in. New optional settings: `MB_REAUTH_REQUIRE_PROOF`,
  `MB_LOGIN_REQUIRE_AMR`, `MB_LOGIN_REQUIRE_ACR`. The OAuth consent page and error pages have a sign-out button.
- 290ac21: More security events are logged: a refused panel role, CSRF token, `Host` or `Origin`, a refused admin token of a known
  person, a successful MCP authentication that calls no tool, and an OAuth token refresh (an audit row per device and
  hour). Refusals are throttled and the next line counts what was held back; a known person also gets an audit row. New setting `MB_AUDIT_LOG=true` (`serve`, `admin`, Worker) writes every audit row to
  standard error too, as a second copy for your log system (ADR-0040).
- 18cfb1b: `structuredContent` now holds the same rows as the text (ADR-0037). A list the text cuts is cut there too, and
  `truncated` says for each such field how many rows are shown and how many there were. Paged tools continue with
  `nextCursor` after the last row shown.

### Patch Changes

- a93afb3: The OAuth consent page says how long the approval lasts.
- a757716: `serve` and the local `admin` commands warn when the database file, or its `-wal` or `-shm` file, can be read or written by
  other users of the host. Nothing is changed: a mode chosen on purpose stays.
- 56d3bc7: The team server removes the preview and the request of a proposed write as soon as it is declined or sent, and those of
  an expired one at the next purge. Before, they stayed until the row was deleted a day later.
- 8540591: Erasing a person also deletes the writes proposed in their name, in the same transaction. One being sent at that moment
  still records its outcome in the audit log.
- f84439f: The composite reports (`report_shop_health`, `report_orders_at_risk`, `report_what_changed`, `report_import_triage`) now send
  their independent Mirakl requests side by side, so they wait for fewer round trips: up to `MB_CONCURRENCY` over stdio, one
  less on a team server. The requests
  and the answers are the same. A Worker at its default 4 MiB response cap still
  reads one at a time, to bound its memory.
- 864f88c: Hardening of untrusted text and input:
  
  - Characters a person cannot see (tag characters, variation selectors, filler letters, zero-width and others) are
    removed from what is read, written out in write approvals and refused in what a write sends. Emoji sequences and the
    joiners of Persian and Indic text are kept.
  - Look-alikes of the untrusted-data marker written with accents, invisible characters, other dashes or full-width
    letters are neutralised. Letters of other scripts are not covered.
  - OAuth codes, tokens and client secrets are redacted from log text, percent-encoded ones included.
  - A client metadata address whose host a URL parser reads as an IPv4 address, or cannot read, is refused.
- e4c54d4: The team server no longer stores a proposed write for a person whose grant or token was removed while the call was
  running.
- 657d21b: The team server sends `Content-Security-Policy` and `X-Frame-Options` on the MCP routes too, not only on the others.
- e01d08d: Write approvals:
  
  - `update_order_tracking` shows the whole `carrier_url`, never shortened. The address must be printable ASCII `https`
    with its host written as the parser reads it (other scripts as punycode, no IP address), and a `carrier_name` with leading, trailing
    or repeated spaces is refused.
  - `decide_order_lines` shows the quantity and state of each line before the title, so a long title cannot cut them off.
  - Every write refuses text the approval cannot show as sent, ids and tracking numbers included: look-alikes of the
    untrusted-data marker, private-use, unassigned and format characters.
- 2da5006: Security fix, team server: the `request refused` log line wrote the workspace name from the URL as the caller sent it.
  A device token pasted into the address left most of itself (40 of its 47 characters) in the log, and control
  characters reached the line. It now writes the name only when it is a well-formed workspace name, else `(invalid)`.
  
  If anyone has pasted a token into the server address, revoke that token (`mirakl-bridge admin token revoke`) and
  issue a new one. Old log lines keep what they hold: check who can read them.
  
  The line is also written at most once a minute per reason and client address, with a `suppressed` count.
- c0d6cfc: `report_import_triage` now says when an error report was longer than the 500 lines it groups, and `report_what_changed`
  says when more shops changed than the 100 it lists.
- 686e592: `search_orders`, `list_returns`, `list_shipments` and `list_accounting_documents` refuse a date range that ends before it
  starts (`MB_INPUT_INVALID`, naming both arguments) before asking Mirakl. The panel's audit filters say which field is
  wrong.
- cdf80dd: The team server counts failed admin and panel sign-ins of a public IPv6 client by its /64. Private addresses reported
  through a trusted proxy are still counted one by one; loopback is never blocked. The admin request log lines now name the
  user and token ids.

## 0.8.1

### Patch Changes

- 9fc181a: The Docker image is built for `linux/arm64` as well as `linux/amd64`, and gets an `X.Y` tag next to `X.Y.Z` and
  `latest`. It is now signed by the release workflow the bridge servers share, so `cosign verify` needs other options: see
  "Docker" in the self-hosting guide. GitHub Releases carry an SBOM and the provenance bundle.

## 0.8.0

### Minor Changes

- 28cbf0f: Optional back-office links: with `MB_BACKOFFICE_LINKS` (or `backofficeLinks` on a connection) `get_order`, `get_offer`, `get_shop` and `get_import_status` link the record. Off by default; no path is built in or verified.
- e675c51: `config snippet` covers Windsurf, Codex, GitHub Copilot CLI, Gemini CLI and Zed, and `--remote` prints the entry for a
  team server. A stdio server that has `MB_URL` but no credential now starts in setup mode (only `whoami`, which says
  what is missing) instead of exiting.
- 67e79ab: Add `admin config export` and `admin config import`: copy instances, shared credentials, workspaces and grants between
  team servers as a file, with secrets (optional) sealed under a passphrase. Local database only.
- 9d41a38: `doctor --clients` checks the configuration files of MCP clients (read only, no value is printed) and `doctor --server
  <url>` checks a team server and, with a device token from a variable or standard input, authentication and the tools
  offered. Plain `doctor` is unchanged, except that an unknown option is now refused.
- 9f2778d: Team server: optional daily and monthly quotas on tool calls and Mirakl requests, per workspace and per grant, with a
  usage view (admin API, `admin` CLI, panel) and the caller's remaining quota in `whoami` (ADR-0028). Off unless set.
- dd63b8a: Add MCP Apps views (order timeline, shop health, import errors), off unless `MB_VIEWS=true` and offered only to
  clients that declare the extension.
- 60cc7fe: Experimental MCP Tasks, off unless `MB_TASKS=true` (stdio and `serve`): a client that declares the
  `io.modelcontextprotocol/tasks` extension gets the offer export and the composite reports as tasks it can poll and
  cancel (ADR-0030). Not on the Cloudflare Worker. `serve` migrates its database to schema version 7.
- 91eff7b: Keep a Mirakl key in the macOS Keychain, Windows Credential Manager or the Linux Secret Service with
  `mirakl-bridge keychain store`, and use `keychain:<name>` where the configuration expects the secret. A stored key is
  only released to the instance it was stored for.
- ee580b8: Team server: `MB_PUBLIC_CATALOGUE=true` serves a public, list-only tool catalogue at `/catalogue/mcp` for registries and directories. Off by default; every call is refused.
- cf698c9: Optional query cache (`MB_CACHE=true`, off by default, ADR-0025): reference data, the catalog model and the shop list
  are reused per credential for 2 to 10 minutes. Results that used it say so, with the age of the data.
- c7a6a99: Add opt-in self-monitoring: with `MB_OTEL=true` and `MB_OTEL_ENDPOINT`, stdio, `serve` and the Cloudflare Worker send
  OTLP/HTTP (JSON) traces, metrics and logs about tool calls and Mirakl requests. Off by default; no argument values,
  identifiers, marketplace text or secrets are sent. See docs/guide/observability.md.

### Patch Changes

- Dependency updates since 0.7.0:
  
  - `@modelcontextprotocol/server` 2.5.0 → 2.6.0
  - `smol-toml` 1.9.1: new
- 9bda8d0: `admin export --force` now replaces a file only once the new one is complete, and `admin export` and `admin import-sql`
  refuse to write over the database (`MB_DATABASE`) or the files beside it.
- 1666d75: Team server: a request body that is not valid JSON is now always refused with a JSON-RPC parse error. Before, an authenticated client could put byte-order marks in front of a batch of calls and have it run as one request, past the refusal of batches and the per-minute limits.
- 78955e9: Update the MCP TypeScript SDK to 2.6.0.
- 24cc090: Phase 8 review: with the query cache on, shop names read with an old key are no longer used after the key is replaced.
  On a team server, a change of access sent together with quotas is audited as an update, and a task whose credential was
  replaced as it finished says that access ended.
- 5a37d89: `--secret-env` no longer repeats its argument in an error. Given the secret itself instead of a variable's name (for
  example `--secret-env "$TOKEN"`), `admin` printed it.

## 0.7.0

### Minor Changes

- b973ecf: Experimental opt-in writes on stdio (ADR-0024). Off by default. Set `MB_WRITES=true` (or `writes: true` on a connection in `MB_CONFIG`) together with `MB_WRITES_EXPERIMENTAL=true` to offer the write tools, starting with `confirm_order_shipment`. Each write is shown with the exact change and sent only after you approve it in your client (MCP elicitation); a client that cannot show approvals makes write tools refuse. `MB_WRITE_LIMIT` (default 20) caps approved writes per day and `MB_WRITE_PRICE_CHANGE_PCT` (default 20) sets when a price change needs its own confirmation. `whoami` now says whether writes are on, how your client can approve them and how many are left today.
- 03385f7: Experimental opt-in writes on the team server (ADR-0024). They are off by default and need `MB_WRITES=true` and `MB_WRITES_EXPERIMENTAL=true` for the deployment, plus `writes` on the workspace, the grant and the device token. A person approves each change on the panel page `/account/approvals/<id>` (the page shows the exact change and needs a recent sign-in) or, when the workspace policy is `client`, in the client. Approved writes are limited per grant and per server and day (`MB_WRITE_LIMIT_GRANT`, `MB_WRITE_LIMIT_DEPLOYMENT`, `MB_WRITE_PRICE_CHANGE_PCT`), every step leaves an audit row of kind `write` (names and ids, never values), and the request is sent only after its intent row is written. The database gains migration 5. Owners turn the switches on (admins can turn them off), in the admin API, `mirakl-bridge admin` (`--writes`, `--writes-experimental`, `--approval-policy panel|client`, `token create --writes`) and the panel. Device tokens are read-only unless made with writes. OAuth gains the scope `mirakl:write`: the consent page shows an unticked box when the client asks for it and every switch allows it, and a read-only token that calls a write tool gets 403 `insufficient_scope`.

### Patch Changes

- d0fc51d: The team server now writes audit rows for prompt requests and argument completion, not only tool calls (names only, never what was typed). Resources only describe the tools and API codes you are served. In stdio mode, one request of the call budget stays back for the OAuth token exchange, as on the team server, so `whoami` names the tools this hides. The shop-review prompt no longer promises contact details and plans a seller connection without operator-only tools; `whoami` no longer suggests setting `MB_TOOLS` or `MB_GROUPS` on a team server and no longer lists operator-only tools as a gap for a seller connection.
- Dependency updates since 0.6.0:
  
  - `@modelcontextprotocol/server` 2.4.0 → 2.5.0
  - `hono` 4.13.24 → 4.13.27
  - `jose` 6.2.19 → 6.3.1 (bundled)
- 5538741: Fixes from the Phase 6 review of the tools and reports:
  
  - `report_import_triage` refuses `shop_id` for seller connections, like every other operator-only argument.
  - A report no longer fails as a whole when one part is rate limited, times out or gets a server error from Mirakl: the parts already read are kept and the failed part is marked `unavailable` in the coverage table.
  - `report_what_changed` and `report_orders_at_risk` say, on later pages, that rows may shift between pages. `report_what_changed` checks its 7-day window on every call (with a short grace after the first page), applies `shop_ids` to the import parts too, and marks the offers count as not exact when the export was cut.
  - `list_offers` pages the operator delta with a cursor.
  - Date-times without a zone are read as UTC on every machine, and sent to Mirakl with a `Z`.
  - `shop_name` finds shops in a grant limited to up to 100 shops by reading those shops, not the first 200 of the marketplace.
  - `list_product_imports` with `kind` products refuses `cursor` before any request.
  - A cursor made by hand can no longer ask for more rows than a tool's `limit` allows, and path values `.` and `..` are refused.
  - With customer data off, attachment names in `get_thread` and document file names in `get_order` are hidden, like the rest of what a customer wrote.
- 56e6ad9: Text from the marketplace inside `structuredContent` is now cleaned like the enveloped text: control, bidirectional and zero-width characters are removed and look-alikes of the envelope marker are neutralised. The result's `_meta["mirakl-bridge/result"]` carries `structuredUntrusted: true`, a reminder that those strings are data. Clients that pass `structuredContent` to a model should treat it as data, not instructions.
- 9f9d6f9: The server instructions and the `whoami` description no longer suggest calling `whoami` before other tools: every tool uses the default connection when none is named. In model evals, assistants had been checking the connection first instead of answering the question.

## 0.6.0

### Minor Changes

- abc9956: Team server (`serve` and the Cloudflare Worker): OAuth 2.1 for MCP clients, so claude.ai on the web, the Claude mobile
  apps and IDEs can connect with only the workspace address (`https://<server>/w/<slug>/mcp`): the person signs in, approves
  the app on a consent page, and the connection appears as a device they can revoke. It uses authorization code with PKCE
  (`S256`), resource indicators, protected resource and authorization server metadata, access tokens for one hour and
  refresh tokens that rotate on every use (a replayed one revokes the connection). Apps identify themselves by the address
  of a client metadata document; Dynamic Client Registration exists but is off until an owner turns it on in the panel.
  New settings: `MB_OAUTH` (default `false`: set it to `true` to turn OAuth on, so an upgrade changes nothing by itself) and `MB_OAUTH_CLIENT_HOSTS` (optional allow-list of
  hosts whose apps may be fetched). OAuth is served only when a sign-in provider is configured; with none, nothing changes,
  and device tokens keep working. New panel screen, Connected apps (`/admin/oauth`), connected apps listed with the
  person's devices, and new commands `mirakl-bridge admin oauth clients|disable|enable|dcr`. A database migration (4) adds
  the `oauth_clients`, `oauth_codes` and `oauth_tokens` tables. The export format for moving from `serve` to the Worker
  is now version 2 and carries the apps and their devices, never codes or tokens: apps connect again after a move. The
  reverse proxy must pass `/.well-known/` and `/oauth/`. See the new OAuth guide.

## 0.5.0

### Minor Changes

- d99d7e0: Team server admin API and CLI, behaviour change: a device token for another person (`POST /admin/api/v1/tokens`,
  `mirakl-bridge admin token create --user`) can now be created only by an owner, and on a `personal` workspace (bring your
  own key) nobody can create one for another person; admins create device tokens for themselves only. A refused attempt
  answers 403 and leaves a `refused` audit row. Scripts that used an admin token to hand out device tokens need an owner's
  token. Also: at most 20 device tokens per person per hour (429 above), at most 10 personal-key checks per person per 10
  minutes, token labels refuse bidi and other format characters, demoting an admin to member revokes their admin tokens,
  revoked or expired tokens (and expired sessions) are purged after the audit retention, and the generic credential routes
  (`/credentials`) list and act on shared credentials only (a personal key answers 404 there).
- e3b0ce2: Team server panel: admins and owners can read the audit log in the browser (filters for kind, action, outcome, person,
  workspace, error code and period), export it as a CSV file (recorded as `audit.export`) and see tool-call and
  upstream-request totals per workspace, tool and person for the last 24 hours, 7 or 30 days.
- ecfe555: Team server web panel: the Users and Tokens screens (list and search users by email prefix, roles, disable and enable,
  erase, end a person's sessions, device tokens). New `POST /admin/api/v1/users/<id>/unbind` and
  `mirakl-bridge admin user unbind --user EMAIL` remove a person's sign-in identity and end their sessions; for admins and
  owners it needs an owner.
- 6427bc7: Team server: owners and admins can manage instances, credentials, workspaces and grants from the web panel
  (`/admin/instances`, `/admin/credentials`, `/admin/workspaces`), under the same rules as the admin API. Adding or replacing a
  key checks it against the instance first and never shows the secret again; turning on the customer-data or accounting
  switch still needs an owner and a recent sign-in. Operator workspaces get a shop allowlist picker fed by the instance's
  shop list. Workspaces can now also be created in `personal` mode (each person adds their own key).
- b98364e: Team server (`serve` and the Cloudflare Worker): people can sign in to a new web panel with Google, GitHub, a generic
  OpenID Connect provider or Cloudflare Access. New settings: `MB_GOOGLE_CLIENT_ID`, `MB_GOOGLE_CLIENT_SECRET`,
  `MB_GOOGLE_HOSTED_DOMAIN`, `MB_GITHUB_CLIENT_ID`, `MB_GITHUB_CLIENT_SECRET`, `MB_OIDC_ISSUER`, `MB_OIDC_CLIENT_ID`,
  `MB_OIDC_CLIENT_SECRET`, `MB_OIDC_LABEL`, `MB_OIDC_SCOPES`, `MB_CF_ACCESS_TEAM`, `MB_CF_ACCESS_AUD`,
  `MB_LOGIN_ALLOW_DOMAINS` (verified sign-ins from these email domains become members) and `MB_SESSION_IDLE_MINUTES` /
  `MB_SESSION_MAX_HOURS`. A person signs in only if an admin created them (invitation, bound by verified email) or their
  email domain is allowed; nobody becomes an admin or owner by signing in. A new command, `mirakl-bridge admin
  setup-code`, prints a one-time code that makes the first owner after they sign in (on Workers, the code of the setup
  link works the same way). Sessions are stored on the server, requests are protected against cross-site forgery, sensitive
  actions ask for a recent sign-in again (Google and generic OpenID Connect need a fresh `auth_time`; Cloudflare Access
  accepts a re-verified assertion), and panel requests and successful sign-ins are limited per person. A database
  migration adds the `identities` and `sessions` tables. Without a provider configured nothing changes; stdio and device
  tokens are unaffected. See the new admin panel guide.
- dad6d3a: Team server: a new workspace mode, `personal` (bring your own key). Each person with a grant stores their own Mirakl key
  at `/account/keys` (or an admin does it with `PUT /admin/api/v1/workspaces/<id>/grants/<user>/key`); it is checked
  against the instance when saved, sealed like any credential, and used only for that person's calls. A person without a
  key gets `MB_WORKSPACE_UNAVAILABLE` with a hint to store one. The panel's account area also gets a connect page per
  workspace with settings for Claude Code, Claude Desktop, VS Code, Cursor and Windsurf and a one-time device token,
  a list of your own device tokens to revoke, and your own sessions.

## 0.4.0

### Minor Changes

- 6a944bf: New admin commands for running the team server on Cloudflare: `admin export` and `admin import-sql` move a `serve` database to a Worker with its secrets re-wrapped under the Worker's master key, `admin init --remote` creates the first owner from a one-time setup code read on standard input, and `admin key status` shows the Worker's scheduled master-key rotation.

### Patch Changes

- 075f41b: `mirakl-bridge serve` uses less CPU per request: each request builds only the tools, prompts or resources its message can reach, reads its body once, and the SQLite storage reuses compiled statements. Answers are unchanged.
- 5c11f87: On `mirakl-bridge serve`, a tool that costs more upstream requests than the call budget allows is hidden as before, and on a connection that authenticates with OAuth2 one request of the budget is now kept for the token exchange, so an offered tool can no longer run out of budget halfway. `whoami` says why tools are hidden (`budgetReason`).

## 0.3.0

### Minor Changes

- 785f27c: Add the team server commands. `mirakl-bridge serve` runs one HTTP server for a team (per-workspace MCP endpoints at `/w/<slug>/mcp`, device tokens, encrypted stored credentials, audit log) and fails closed on a missing or wrong master key, an unreadable database or a stored instance that breaks the URL policy. `mirakl-bridge admin <resource> <verb>` manages it, on the local database or on a remote server (`MB_ADMIN_URL` and `MB_ADMIN_TOKEN`): `init`, `instance`, `credential`, `workspace`, `grant`, `token`, `user`, `audit` (list, purge) and `key` (generate, rotate) and `user erase` (owner only; removes a person's access and personal details, keeps the audit trail), with `--json` output and secrets read only from standard input or a named environment variable. `MB_TRUSTED_PROXIES` names the reverse proxies whose `X-Forwarded-For` is believed, so that behind a proxy one bad client no longer blocks everyone; outbound requests re-check DNS and refuse names that resolve to private addresses. Each request carries one JSON-RPC message, each person gets at most a fair share of a shared credential's upstream window, and the request time limit stops the upstream work. The stdio server, `doctor` and `config snippet` are unchanged. See docs/guide/self-hosting.md.

## 0.2.0

### Minor Changes

- a3045f7: Add `list_threads` and `get_thread` (group `messages`): read message threads on orders, offers and seller-operator conversations, with attachments listed by name and size and never downloaded. Customer names show only when the connection turns customer data on.
- 26368a8: Accept `shop_name` wherever an operator tool takes a shop id (`search_orders`, `get_product_offers`, `list_offers`, `get_shop`, `list_product_imports`, `list_accounting_documents`). The name is matched against the shop list ignoring case and accents and cached per credential; an ambiguous name returns the candidates instead of guessing. Resolving a name can read the shop list (up to 2 requests), so these tools now declare a higher cost.
- 70eddd0: Four workflow prompts: `shop-review`, `daily-operations`, `incident-follow-up` and `catalog-import-help`. They plan with the report tools when granted and fall back to basic tools otherwise. The `connection` argument completes from your configured connections and `shop` from shop names already cached (no extra requests; operator connections only).
- f7daf40: `list_product_imports` takes a `kind` (products, offers, prices) and pages offer and price imports; `get_import_status` also reads price and stock imports (text ids such as `pri-7002`). New tool `list_offers`: the operator's offer changes since a date (at most 30 days back) and a seller's own offers.
- 2000a3f: `get_order` now shows open incidents (with their reason code), refunds and cancellations per line, and decodes order and line custom fields against their definitions; `include_documents` adds order document metadata (never the files) and `include_returns` adds the returns of the order. New tool `list_returns` lists customer returns by purchase, state or date, and says so when the instance has no returns API. `diagnose_order` says who must act on an open incident.
- c47bfdb: Add `report_orders_at_risk` and `report_what_changed` (group `reports`). The first lists orders late or close to their deadlines (late shipping, due soon, long acceptance or debit waits, open incidents) by shop and reason, with who must act. The second summarises what changed in a window of at most 7 days: orders, offers, shops, imports and message threads. Both state which parts they read and which they could not (not granted, unavailable, capped, out of budget).
- b71641f: Add `report_shop_health` (one shop or the worst N: orders waiting for acceptance, late shipments, open incidents, failed imports, offer count, who must act; operator only, up to 6 requests) and `report_import_triage` (recent failed or partly rejected imports, error lines grouped by reason with a next step per group; up to 8 requests). Both say which parts they read and which they could not (not granted, unavailable, partial, skipped for budget).
- fcd5b12: Add reference resources for imports (kinds, statuses, reports), Mirakl API codes and operator/seller roles, and extend the orders resource with incidents, refunds and cancellations. `whoami` now warns when a report tool reads tools you do not hold (its parts will be skipped) and names tools hidden by the call budget.
- f5adaa7: Add `get_shop` (state, KPIs and documents on file for one shop; bank, billing and contact details are never shown) and `list_accounting_documents` (invoices and credit notes per shop and period; listing only, off unless the connection turns accounting on with `MB_ACCOUNTING=true`).
- 4da4d08: Add the `messages`, `reports` and `accounting` tool groups (ADR-0017). `accounting` is off unless a connection turns it on with `MB_ACCOUNTING=true` or `accounting: true` in `MB_CONFIG`; `whoami` shows `accounting: on|off`.

### Patch Changes

- 13768fb: Consistency pass over the Phase 6 tools: shared argument wording and schemas, shorter tools/list, one note for "API not enabled" (`list_shipments` now says so instead of failing, as `list_returns` does), reports that read nothing say "nothing could be read" instead of reporting zeros, `report_what_changed` describes `updated_from`, and report totals are named `totalCount`.
- c7ba74b: Review fixes for the Phase 6 reports, prompts and completion. `report_import_triage` no longer takes quadratic time on a long error-report line (input is bounded and digit masking is linear), degrades per import when one error report answers 403 or 404, and refuses an `updated_from` that does not parse. `report_what_changed` degrades the offers part when the export is over the size cap, does not re-check the 7-day window on cursor pages, and sorts by timestamp. `report_orders_at_risk` leaves out orders in terminal states from the incident part and counts distinct orders in its summary. `report_shop_health` accepts `shop_name` (cold cost now up to 8 requests). Prompts name only granted tools and arguments that exist, and shop-name completion values are limited to letters, digits, space and `& ' . , -` (60 characters at most).
- d03f9d9: Phase 6 review fixes for the tools: customer-written text in threads and returns is hidden unless customer data is on; `list_offers` handles oversized and odd exports and refuses a shop filter it cannot apply; sellers cannot use shop filters on import lists; shop-name matches say when they are partial; `get_import_status` checks the import id and no longer hides authentication errors; `get_shop` degrades when shop documents are unavailable; `list_accounting_documents` no longer sends the undocumented `ALL` type; `list_threads` validates the next page token; stricter connection and date validators.

## 0.1.0

### Minor Changes

- f06dadf: First release: a read-only MCP server for Mirakl marketplaces, for operators and sellers. It finds and explains
  orders, shipments, offers, shops, imports and the catalog model, over stdio with `npx mirakl-bridge`. Connect with a
  shop API key, an operator token or OAuth client credentials; customer personal data stays hidden unless a connection
  turns it on.

### Patch Changes

- 0e38e06: `get_import_status` for product imports now reads the source-file error report when that is the only report Mirakl
  has for the import (a file that could not be read), instead of asking for the line report and getting a 404. It no
  longer asks for a report the status says does not exist.
