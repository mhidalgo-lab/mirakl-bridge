# mirakl-bridge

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
