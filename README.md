# mirakl-bridge

[![npm](https://img.shields.io/npm/v/mirakl-bridge)](https://www.npmjs.com/package/mirakl-bridge)
[![CI](https://github.com/mhidalgo-lab/mirakl-bridge/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/mhidalgo-lab/mirakl-bridge/actions/workflows/ci.yml)
[![OpenSSF Scorecard](https://api.scorecard.dev/projects/github.com/mhidalgo-lab/mirakl-bridge/badge)](https://scorecard.dev/viewer/?uri=github.com/mhidalgo-lab/mirakl-bridge)
[![OpenSSF Best Practices](https://www.bestpractices.dev/projects/18681/badge)](https://www.bestpractices.dev/projects/18681)
[![License](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)
[![M8ven Score](https://m8ven.ai/badge/mcp/mhidalgo-lab/mirakl-bridge)](https://m8ven.ai/mcp/mhidalgo-lab/mirakl-bridge?s=readme)
[![Mirakl Bridge MCP on mcprush](https://mcprush.com/badge/mirakl-bridge-mcp/score.svg)](https://mcprush.com/to/mirakl-bridge-mcp?ref=badge)

An MCP server that lets AI assistants read a **Mirakl marketplace**: find orders and explain **why an order is
stuck**, follow shipments, compare seller offers and see **why an offer is not buyable**, read the operator's catalog
model (categories, attributes, value lists), decode platform codes, and find out **why a product import failed**.

> **Unofficial.** mirakl-bridge is an independent open-source project. It is not affiliated with, endorsed by or
> supported by Mirakl. See [NOTICE](NOTICE).

- **Read-only by default.** Every tool offered out of the box only reads (GET requests through a typed operation
  catalogue): it cannot accept, ship, refund, cancel, import or change anything. Experimental opt-in writes exist (off
  unless you turn every write switch on, unverified against a real marketplace; each write approved by a person and
  limited per day): see "Writes (experimental)" in [docs/guide/configuration.md](docs/guide/configuration.md).
- **Operator and seller aware.** Works with a shop (seller) API key or an operator credential (API key, bearer token
  or OAuth client credentials). Tools that need an operator are only offered when one is configured, and every
  answer says which connection it comes from. Several connections (instances, shops, operator) can be configured.
- **Customer data off by default.** Customer names, addresses and contact details are hidden unless a connection
  is configured to show them (`MB_CUSTOMER_DATA=true`).
- **Safe with untrusted text.** Product titles, shop names, messages and import reports come back inside marked
  `<untrusted-data>` blocks; credentials are never echoed or logged; requests are budgeted, rate-limited and bounded.

## Quick start (Claude Code, Cursor, VS Code, Claude Desktop)

You need your instance address (for example `https://your-marketplace.mirakl.net`) and a credential:

| You are | Credential | Settings |
|---|---|---|
| A seller (shop) | Shop API key | `MB_URL`, `MB_API_KEY` |
| The operator | Operator API key | `MB_URL`, `MB_API_KEY`, `MB_ROLE=operator` |
| The operator | API token | `MB_URL`, `MB_TOKEN` |
| The operator | OAuth client (client credentials) | `MB_URL`, `MB_OAUTH_CLIENT_ID`, `MB_OAUTH_CLIENT_SECRET` |

Install the program once (Node.js 24 or later), and again to update it:

```sh
npm install -g mirakl-bridge
mirakl-bridge config snippet claude-code   # or: claude-desktop, cursor, vscode, windsurf, codex, copilot-cli, gemini-cli, zed
```

prints a configuration block with placeholders. For Claude Code with a shop key:

```sh
claude mcp add mirakl \
  -e MB_URL=https://<your-marketplace>.mirakl.net \
  -e MB_API_KEY=<your-shop-api-key> \
  -- mirakl-bridge
```

Then ask: *"Am I connected as operator or seller?"*, *"Which orders are waiting for acceptance?"*, *"Why is order
ORD-1001-B stuck?"*, *"Why was product import 5002 rejected?"*

Check a configuration without an MCP client: `MB_URL=… MB_API_KEY=… mirakl-bridge doctor`.

Do not start the server with `npx` in a client's entry: the client starts it in the open project, and `npx` runs programs
that folder brings along, which then get your key.

The Claude Code plugin in [`plugins/mirakl-bridge`](plugins/mirakl-bridge) adds the server, two commands
(`/mirakl-order`, `/mirakl-import`) and skills; it asks for the settings once and keeps the key in the system keychain.

More: [connect your MCP client](docs/guide/clients.md), [local quick start](docs/guide/quickstart-local.md), [configuration](docs/guide/configuration.md) (several
connections, OAuth, multi-shop users), [troubleshooting](docs/guide/troubleshooting.md).

## Tools

| Tool | What it answers |
|---|---|
| `whoami` | Which instance and credential am I using, operator or seller? Does it work? |
| `search_orders` | Which orders match these states, shops, SKUs, dates or incidents? |
| `get_order` | What is in this order (or every seller order of a purchase): lines, open incidents, refunds, cancellations, custom fields, shipments; optionally document metadata and returns? |
| `list_shipments` | Which shipments exist, in which state, with which carrier and tracking? |
| `list_returns` | Which customer returns exist, in which state and why? Says so when the instance has no returns feature. |
| `diagnose_order` | What is this order waiting for, and what is wrong with it? Check by check. |
| `list_shops` | Which sellers exist, in which state, with what grade and approval rate? (operator) |
| `get_shop` | How is one shop doing: state, KPIs, documents on file? |
| `get_product_offers` | Who sells these products, at what price and stock; why is an offer inactive? |
| `get_offer` | Everything about one offer. |
| `list_offers` | Which offers changed since a date (operator), or what does this shop sell (seller)? |
| `list_hierarchies` | Which category codes exist? |
| `list_product_attributes` | Which attributes are required in a category; which value list does one use? |
| `list_value_lists` | Which values does a list allow? |
| `list_reference_data` | What do reason, shipping type, carrier, offer state, channel and custom field codes mean? |
| `list_threads` | Which message threads are waiting for a shop reply? Which threads are about this order or offer? |
| `report_orders_at_risk` | Which orders are late or about to be, by shop and reason, and who must act? |
| `report_what_changed` | What changed on the marketplace since yesterday: orders, offers, shops, imports, threads? |
| `get_thread` | What was said in this thread? Which files were attached? |
| `list_accounting_documents` | Which invoices and credit notes exist per shop and period? (off unless `MB_ACCOUNTING=true`) |
| `list_product_imports` | Which product, offer or price imports failed recently? |
| `get_import_status` | Why did this product, offer, price, stock, hierarchy, attribute or value-list import fail? |
| `report_shop_health` | How is this shop doing, or which shops are in the worst health (late shipments, incidents, failed imports, who must act)? |
| `report_import_triage` | Which imports failed this week, why (error lines grouped by reason) and what to do next? |

Full arguments: [docs/reference/tools.md](docs/reference/tools.md). Prompts: `investigate-order`,
`investigate-import`, `orders-needing-attention`, and the workflows `shop-review`, `daily-operations`, `incident-follow-up`, `catalog-import-help` (they use the report tools when granted and basic tools otherwise; `connection` completes from your configuration, `shop` from shop names already seen). Resources: `mirakl-bridge://reference/orders`, `…/imports`, `…/api-codes`, `…/roles`.

## Team server (self-hosted)

For a team that should not hand an operator token to every person, `mirakl-bridge serve` runs one HTTP server (Node,
SQLite) that keeps the Mirakl credentials **encrypted** and gives each person a **device token** for one workspace:

- a workspace is one instance and one credential with the tool groups it offers; a grant gives each person a subset of
  it and, for operator workspaces, can limit them to some **shops**;
- customer personal data and accounting documents are off unless the workspace **and** the grant allow them; Mirakl
  answers are not written to the database, except for a short time in two opt-in cases: the preview of a write that waits
  for approval, and the (sealed) result of a call run as a task; a few are cached in memory for minutes
  ([what is stored](docs/security/data-protection.md));
- an **audit log** (who used which tool, with argument names only, never values), per-person and per-device limits,
  shared limits for the Mirakl credential, and an admin API and `admin` command for setup;
- optional **pass-through** workspaces where each caller brings their own Mirakl key per request, and **personal**
  workspaces where each person stores their own key (kept encrypted, used only for their calls);
- a **web panel** (sign in with Google, GitHub, OpenID Connect or Cloudflare Access) where owners and admins manage
  instances, credentials, workspaces, grants, people, tokens and the audit log, and everyone connects their assistant
  with ready settings for Claude Code, Claude Desktop, VS Code, Cursor and Windsurf;
- **OAuth 2.1** for MCP clients that cannot take a pasted header (claude.ai on the web, the Claude mobile apps, IDEs): add
  the workspace address, sign in, approve on a consent page; each connection is a device a person can see and revoke
  ([guide](docs/guide/oauth.md), [compatibility](docs/reference/compatibility.md)).

It is read-only by default like the local mode, listens on loopback and expects a TLS reverse proxy in front. The same server also
runs on a Cloudflare Worker. Start with the [self-hosting guide](docs/guide/self-hosting.md) (or the
[Cloudflare guide](docs/guide/cloudflare.md)) and the [admin panel guide](docs/guide/admin-panel.md); what it protects, and what it does not, is in the
[threat model](docs/THREAT_MODEL.md) and the [security inventories](docs/security/).

## Status and roadmap

The local stdio server and the team server (self-hosted and on Cloudflare Workers, with the admin panel and OAuth for web
and mobile clients) are on npm and as a container image. Writes, MCP Tasks, MCP Apps views and back-office links are off
by default: they have not been checked against a real marketplace or a real client yet. What is left before 1.0 is
hardening and those checks. See [docs/ROADMAP.md](docs/ROADMAP.md).

## Versions and support

Below 1.0 only the latest release is supported, and names can still change between minor versions. What 1.0 will keep
stable and for how long versions are fixed: [support policy](docs/reference/support.md). How to check a download:
[verify a release](docs/guide/verify-release.md).

## Contributing and security

[CONTRIBUTING.md](CONTRIBUTING.md) (DCO sign-off), [AGENTS.md](AGENTS.md) (rules for humans and coding agents),
[SECURITY.md](SECURITY.md) (private vulnerability reporting), [docs/THREAT_MODEL.md](docs/THREAT_MODEL.md).

## License

[Apache-2.0](LICENSE).
