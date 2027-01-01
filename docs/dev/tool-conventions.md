# Tool conventions

Rules for every tool in `packages/core/src/tools`. The catalogue tests (`catalogue.test.ts`) enforce most of them.

## Naming and grouping

- `verb_noun` in snake_case: `search_orders`, `get_order`, `list_shops`, `diagnose_order`.
- Title: at most 40 characters, sentence case.
- Group: `core` (whoami), `orders`, `offers`, `shops`, `catalog`, `imports`, `diagnostics`. `writes` is reserved
  (ADR-0010).
- Roles: `operator`, `seller` or both (ADR-0006). Tools that read marketplace-wide data are operator-only.
- Kind: `read`. Annotations are derived (`readOnlyHint: true`, `openWorldHint: true`).

## Descriptions

At most 600 characters, in this order:

1. Purpose first, starting with a verb ("List…", "Get…", "Explain…").
2. What it returns, in a few words.
3. The confusable neighbour by name ("Use get_order for the lines…").
4. `Paged: pass nextCursor back as cursor.` or `Not paged.`
5. For cost 5 or more: `Cold call: up to N Mirakl requests.`

Use the words people type (stuck, late, rejected, inactive, tracking) and keep descriptions distinct: the overlap
test fails when two descriptions share too many words. Run `pnpm eval:router` after changing one.

## Arguments

- Only names from `ARGUMENT_VOCABULARY` (`tools/common.ts`) at the top level: `connection`, `order_id`,
  `commercial_id`, `order_ids`, `shop_ids`, `product_skus`, `states`, `created_from`, `updated_from`, `limit`,
  `cursor`, `format`, `kind`, `contains`… Add to the vocabulary deliberately.
- Reuse the argument builders in `common.ts`; describe every argument with an example. Defaults are in the schema.
- Never an argument that carries a secret, a URL, a path or a raw query string.

- The same concept has the same name and schema in every tool: dates `created_from`/`created_to`/`updated_from`/
  `updated_to` (`dateTimeArg`; in a list, a `_to` without a time covers its whole day: `endOfDay`), `limit` (`limitArg`,
  at most `HARD_LIMITS.maxRows`), `cursor`, `format`, `shop_id` for one shop and `shop_ids` for a list, `kind`,
  `states`. `consistency.test.ts` compares schemas across tools.
- Seek-paginated Mirakl APIs (returns, threads, offer and price imports, invoices) set their own page size, so those
  tools take `cursor` and no `limit`.

## Behaviour

- Resolve the connection with `resolveConnection(ctx, args, roles)`; refuse operator-only arguments with
  `operatorOnly`; name the connection in the summary (`where(conn)`).
- `shop_name` resolves against the shop list (`resolveShopFilter`): it works only for a caller who holds
  `list_shops` (otherwise pass the shop id), says in a note when the match was partial or the list was cut at the
  page cap, and keys its cache on `conn.credentialId`. Customer-written text (thread topics and bodies, return
  descriptions) is hidden unless `conn.customerData === true` (ADR-0013); composites reading orders' returns do so
  only for a caller who holds `list_returns` (`mayRead`).
- Every upstream request goes through `callMirakl` with an operation from `mirakl/operations.ts`.
- Caching is declared on the operation (`cache`, ADR-0025), never in a tool, and only for definitions that change
  rarely. A read that must be current (a check of access, anything a write relies on) passes `fresh: true` or runs
  without `ctx.cacheUse`.
- Declare `cost` as the worst case; `tools.test.ts` measures it.
- Degrade, do not fail, when an optional part is unavailable (an API not enabled): say so in a note and mark the
  affected check `unknown`. Use `notEnabledNote("Returns")` so the sentence is the same everywhere.

## Output

Structured output keys are the same everywhere: `connection`; for lists `items`, `totalCount` (when Mirakl gives
one) and `nextCursor` (only when more rows exist); for reports `coverage`. Row columns are snake_case, ids end in
`_id`, dates are ISO strings (`created`, `updated`), and "who acts" is `who_must_act` with a code `reason`.

Return through `shapeResult`: `summary` (one line, ours), `notes` (ours), `blocks` (upstream data, enveloped),
`structured` (for `structuredContent`), `meta`. `shapeResult` cleans every string in `structured` and marks it untrusted in `_meta` (ADR-0008, P6-20), but does not envelope it. Never put upstream text in `summary` or `notes`; codes may appear
only after checking them against a strict pattern. Say when output was cut, when data was partial, and when a check
could not be made.

`shapeResult` cuts a list of `structured` where the text stops (ADR-0037) and adds `truncated`
(`{ field: { shown, total } }`). Give the block and the `structured` field the same array, or it is not cut; the test
`structured-cap.test.ts` runs every tool with one row allowed. A paged tool passes `resume`, so that `nextCursor`
continues after the last row shown.

Declare the shape of `structured` in `packages/core/src/tools/output-schemas.ts` (ADR-0041): open objects, a field
optional unless every result has it, codes and states as text. `connect()` in the tests compares every result with it, so
a field that is not declared fails. Then refresh the contract: `UPDATE_CONTRACT=1 pnpm vitest run contract.test`.

## Errors

Throw `MbError` with a code from `errors.ts`, a message that does not quote user input or upstream text, and a hint
that names the next step (often another tool). Upstream text goes into `details` only. A host may refuse a call before
its handler runs (`MB_QUOTA_EXCEEDED`, ADR-0028).

## Shop scope

A connection (operator role only) may carry a shop allowlist: a team grant limited to some shops (ADR-0018, `Connection.shopAllowlist`).
Every tool declares `shopScope`, and the registry refuses a tool without one. Without an allowlist, and for every seller
connection, nothing below changes anything.

| Mode | Meaning |
|---|---|
| `filter` | The tool's shop arguments are narrowed to the allowlist: none given means the allowlist, an id outside it is refused with `MB_SHOP_NOT_GRANTED` before any request. Where the upstream filter takes one shop (`shop_id`), none given is allowed only for an allowlist of one, otherwise the call is refused with `MB_INPUT_INVALID` ("give shop_id"): never run unfiltered. Response rows whose shop is missing or outside the allowlist are dropped (fail closed) and a note says how many. |
| `check` | A single record without a shop filter. The response's shop must be in the allowlist; a mismatch or a missing shop answers `MB_NOT_FOUND` ("not found among the shops this grant allows"), worded the same as a record that does not exist, with nothing of the response returned. |
| `global` | Marketplace-wide reference data, the same for every shop. |
| `hidden` | A list that cannot be filtered by shop. `ToolRegistry.select({ shopScoped: true })` does not select it, and the handler refuses (`MB_TOOL_DISABLED`) if called anyway. |

Use the helpers in `tools/common.ts`: `narrowShops`, `narrowSingleShop`, `assertShopGranted`, `keepGrantedRows`,
`refuseWhenShopScoped`; `resolveShopFilter` narrows `shop_id`, `shop_ids` and `shop_name` (a name is matched among the
granted shops only). A composite narrows each part it reads or skips it with a stated reason; it is `hidden` only if no
part can be narrowed. `packages/core/test/shop-scope.test.ts` is table-driven over every tool; `catalogue.test.ts` fails
when a tool has no mode or this table misses one.

Catalogue imports (hierarchies, attributes, value lists) belong to no shop and stay readable by shop-scoped grants, like `list_hierarchies`.

| Tool | Mode | Why |
|---|---|---|
| `whoami` | global | Shows our own configuration, including the allowlist. |
| `list_hierarchies` | global | Catalog model of the marketplace. |
| `list_product_attributes` | global | Catalog model of the marketplace. |
| `list_value_lists` | global | Catalog model of the marketplace. |
| `list_reference_data` | global | Platform codes and labels. |
| `list_shops` | filter | `shop_ids` filter upstream; rows carry `shop_id`. |
| `get_shop` | filter | One shop: `shop_id` or `shop_name`, narrowed to the allowlist. |
| `search_orders` | filter | `shop_ids` filter upstream; rows carry `shop_id`. |
| `get_order` | check | Lookup by order or commercial id; only orders of granted shops are kept, none left is "not found". |
| `diagnose_order` | check | Same lookup as `get_order`; checks and shipments are read only for the orders kept. |
| `list_shipments` | hidden | Shipments are filtered by order id and carry no shop. |
| `list_returns` | hidden | Returns are filtered by purchase and carry no shop. |
| `list_offers` | filter | The OF51 export is filtered by shop id here; with no shop column it refuses. |
| `get_product_offers` | filter | `shop_ids` filter upstream; rows carry `shop_id`. |
| `get_offer` | check | One offer by id; its `shop_id` is checked after the response. |
| `list_product_imports` | filter | Upstream filter takes one `shop_id`; rows carry `shop_id`. |
| `get_import_status` | check | The status row's `shop_id` is checked before the error report is read; price imports are read for one granted shop (`shop_id`); imports of hierarchies, attributes and value lists belong to no shop. |
| `list_threads` | hidden | Threads carry no shop id or filter. |
| `get_thread` | check | The thread's SHOP participants must all be granted shops (an assumption to verify, docs/RESEARCH.md). |
| `list_accounting_documents` | filter | Upstream filter takes one shop; rows carry `shop_id`. Still off unless the connection turns accounting on. |
| `report_orders_at_risk` | filter | Every order read is filtered by `shop_ids`. |
| `report_what_changed` | filter | Orders, offers and shops filtered by shop; imports filtered by the one granted or asked-for shop, skipped for several shops (never read unfiltered); threads skipped with a stated reason. |
| `report_shop_health` | filter | One shop, or the ranking over the allowlist; imports filtered by one shop, skipped (coverage says so) for a grant of several shops. |
| `report_import_triage` | filter | One shop (`shop_id`), as `list_product_imports`. |
| `confirm_order_shipment` | check | Write (ADR-0024): the order is read first and its shop checked before anything is proposed; outside the grant it is "not found". |
| `reply_to_thread` | check | Write (ADR-0024): the thread is read first and all its SHOP participants must be granted shops (as `get_thread`); outside the grant it is "not found". |
| `open_order_incident` | check | Write (ADR-0024): the order is read first and its shop checked before anything is proposed; outside the grant it is "not found". |
| `close_order_incident` | check | Write (ADR-0024): as `open_order_incident`. |
| `update_offers` | check | Write (ADR-0024): every offer is read first and its `shop_id` checked before anything is proposed; outside the grant it is "not found". |
| `decide_order_lines` | check | Write (ADR-0024): the order is read first and its shop checked before anything is proposed; outside the grant it is "not found". |
| `update_order_tracking` | check | Write (ADR-0024): the order is read first and its shop checked before anything is proposed; outside the grant it is "not found". |

## Composite tools

A composite answers one question by reading what several tools read (group `reports`, ADR-0009, P6-17).

- Declare `reads`: the names of the tools whose data it uses. The registry and `catalogue`/`composites` tests check
  they exist; `whoami` uses the list to warn.
- Check the grant with `mayRead(ctx, tool)` before each part. A part the caller does not hold is skipped, never
  attempted; do not widen what a caller can read by going through a composite.
- Say what each part did with one of these coverage statuses: `read`, `not granted` (the caller lacks the tool),
  `unavailable` (the instance or API refused or lacks the feature), `partial` (cut by a limit or paging), `skipped
  (budget)` (the call budget ran out). A part that was not `read` is never reported as healthy.
- `cost` is the most upstream requests the whole call can make and must be within the call budget
  (`MB_CALL_BUDGET`, default in `DEFAULT_LIMITS`); a composite above the budget is hidden and `whoami` names it.
- Forward facts from the parts as codes (state, reason, counts, ids checked against a strict pattern), never as
  upstream text: no shop, product or message text in `summary` or `notes`; structured fields are cleaned and marked untrusted by `shapeResult`, but a composite still forwards codes and counts rather than text.
  `packages/core/test/composites.test.ts` calls every `reports` tool against poisoned upstream data and fails when
  the canary appears outside an envelope or a marker look-alike or hidden character appears in `structuredContent`; add the tool's arguments to `COMPOSITE_ARGS` there if it needs any.

## Checklist for a new tool

- [ ] operation(s) in `mirakl/operations.ts` with roles and parameters
- [ ] definition, registered in `tools/index.ts`, with its `shopScope` and a row in the "Shop scope" table
- [ ] behaviour tests against `FakeMirakl` (extend the invented marketplace if needed)
- [ ] a case in `hostile.test.ts`
- [ ] router eval cases in `scripts/evals/dataset.json`, baseline updated if it improves
- [ ] `pnpm docs:tools`
- [ ] a line in the plugin's workflows skill and the README table
- [ ] changeset
- [ ] composite (group `reports`): `reads` declared, entry in `COMPOSITE_ARGS` of `composites.test.ts`
