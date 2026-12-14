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
  `updated_to` (`dateTimeArg`), `limit` (`limitArg`, at most `HARD_LIMITS.maxRows`), `cursor`, `format`, `shop_id`
  for one shop and `shop_ids` for a list, `kind`, `states`. `consistency.test.ts` compares schemas across tools.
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
- Declare `cost` as the worst case; `tools.test.ts` measures it.
- Degrade, do not fail, when an optional part is unavailable (an API not enabled): say so in a note and mark the
  affected check `unknown`. Use `notEnabledNote("Returns")` so the sentence is the same everywhere.

## Output

Structured output keys are the same everywhere: `connection`; for lists `items`, `totalCount` (when Mirakl gives
one) and `nextCursor` (only when more rows exist); for reports `coverage`. Row columns are snake_case, ids end in
`_id`, dates are ISO strings (`created`, `updated`), and "who acts" is `who_must_act` with a code `reason`.

Return through `shapeResult`: `summary` (one line, ours), `notes` (ours), `blocks` (upstream data, enveloped),
`structured` (for `structuredContent`), `meta`. Never put upstream text in `summary` or `notes`; codes may appear
only after checking them against a strict pattern. Say when output was cut, when data was partial, and when a check
could not be made.

## Errors

Throw `MbError` with a code from `errors.ts`, a message that does not quote user input or upstream text, and a hint
that names the next step (often another tool). Upstream text goes into `details` only.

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
  upstream text: no shop, product or message text in `summary`, `notes` or structured fields outside the envelope.
  `packages/core/test/composites.test.ts` calls every `reports` tool against poisoned upstream data and fails when
  the canary appears outside an envelope; add the tool's arguments to `COMPOSITE_ARGS` there if it needs any.

## Checklist for a new tool

- [ ] operation(s) in `mirakl/operations.ts` with roles and parameters
- [ ] definition, registered in `tools/index.ts`
- [ ] behaviour tests against `FakeMirakl` (extend the invented marketplace if needed)
- [ ] a case in `hostile.test.ts`
- [ ] router eval cases in `scripts/evals/dataset.json`, baseline updated if it improves
- [ ] `pnpm docs:tools`
- [ ] a line in the plugin's workflows skill and the README table
- [ ] changeset
- [ ] composite (group `reports`): `reads` declared, entry in `COMPOSITE_ARGS` of `composites.test.ts`
