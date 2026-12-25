# Research: the Mirakl Marketplace Platform APIs

Facts this project relies on, in our own words, with public sources. **Verified** means read in the public
documentation; **to-verify** means inferred or not yet observed on a real instance (the Phase 0 spike checks them,
`docs/tasks/phase-0/P0-02-spike-instance.md`). Code handles to-verify behaviour defensively. **Observed** marks
behaviour seen on a real instance; observations are written as platform behaviour and never name the instance or
include its data (ADR-0015).

Source for everything below unless noted: the Mirakl developer portal, Marketplace Platform (MMP) REST API references
for the operator and seller APIs and the authentication guides, <https://developer.mirakl.com>.

## Instances and base URL

- Each marketplace has its own instance; the API base is `https://<instance>/api` (commonly a `*.mirakl.net` host;
  custom domains exist). **Verified.**
- API codes (`OR11`, `P11`, `ST11`…) name operations in the documentation; we use them as operation codes. **Verified.**
- `GET /version` (V01) answers without business data and works as a health check; its body may change. **Verified.**

## Authentication

| Credential | Header | Role | Status |
|---|---|---|---|
| Shop API key | `Authorization: <key>` (raw) | seller | verified |
| Operator API key | `Authorization: <key>` (raw) | operator | deprecated: existing keys keep working, Mirakl recommends OAuth 2.0, and new operator keys can no longer be created (**observed** in the back office) |
| API token / operator token | `Authorization: Bearer <token>` | operator | verified; **observed** (an operator token and a front-office token both read every API the spike calls) |
| OAuth 2.0 client credentials | `POST` form `grant_type=client_credentials&client_id&client_secret` to `https://auth.mirakl.net/oauth/token`; then `Authorization: Bearer <access_token>` | operator | verified; **observed** working with a client created by an operator user |

- The token response carries `access_token`, `token_type` and `expires_in` (about one hour). **Verified.**
- Each OAuth client belongs to one authentication host, by environment: `auth.mirakl.net` (production),
  `auth-preprod.mirakl.net` (pre-production) and `auth-dev.mirakl.net` (development), from Mirakl's authentication
  guide; Mirakl Connect documents `auth-test.mirakl.net` for its test stage. **Verified.** A client made for a
  non-production instance worked only on `auth-dev`, so the host follows the environment the instance is registered
  as, which its name does not always show. **Observed.**
- Every other host answers that client with 401 and the standard OAuth error `invalid_client`, whether the
  credentials go in the form body or in a Basic header, exactly as for a wrong secret. **Observed.** So
  `invalid_client` means "wrong credentials or wrong host": try the other hosts before doubting the secret.
- An operator user can create an OAuth client themselves in the Mirakl dashboard and choose its token lifetime
  there; `expires_in` reflects that choice (one client was set to 600 minutes). The client credentials grant returns
  no refresh token: a client asks for a new token when the old one expires. **Observed.**
- A seller user with access to several shops passes `shop_id` on calls. **Verified.**
- A rejected credential gets 401 on every API, the version API (V01) included: V01 is not an unauthenticated health
  check. **Observed.**

## Rate limits and errors

- Mirakl documents call-frequency limits per API and answers 429 when they are exceeded; `Retry-After` may be sent.
  **Verified** (limits differ per API; exact values **to-verify** per instance).
- Successful responses carry no rate-limit headers (no remaining or reset counts), so a client cannot pace itself
  ahead of a 429; it can only honour `Retry-After` when refused. **Observed.** Every JSON API answered
  `application/json`. **Observed.**
- Errors come back as JSON with `message` and sometimes `errors[]` (`code`, `field`, `message`). **Verified**, exact
  shape varies per API.
- 401 is a missing or invalid credential; 403 a credential that may not call this API (often the wrong role). 404
  also covers APIs not enabled on the instance (for example multi-shipment). **Verified.** **Observed:** a rejected
  token gets 401, and an unknown import or offer id gets 404, each with a JSON body of exactly `message` and
  `status`. The 403 shape and a disabled API's answer were not observed (no seller key; every API called was
  enabled).

## Orders (OR11) and shipments (ST11)

- `GET /orders`: offset paging (`max` ≤ 100, `offset`, `total_count`), filters `order_ids`, `order_state_codes`,
  `start_date`/`end_date`, `start_update_date`/`end_update_date`, `has_incident`, `customer_debited`, `paginate`;
  operator-only `commercial_ids`, `shop_ids`, `product_skus`, `customer_ids`; seller `shop_id`. Too many ids answer
  400. **Verified.**
- Order states: `STAGING`, `WAITING_ACCEPTANCE`, `WAITING_DEBIT`, `WAITING_DEBIT_PAYMENT`, `SHIPPING`, `SHIPPED`,
  `TO_COLLECT`, `RECEIVED`, `CLOSED`, `REFUSED`, `CANCELED`; order line states add `INCIDENT_OPEN` and `REFUNDED`
  (`WAITING_REFUND*` are deprecated). **Verified.**
- An order belongs to one shop; a customer purchase (commercial order) is split into one order per shop. **Verified.**
- Order fields used: `order_id`, `commercial_id`, `order_state`, `order_state_reason_code`, `shop_id`, `shop_name`,
  `created_date`, `last_updated_date`, `customer_debited_date`, `shipping_deadline`, `total_price`,
  `currency_iso_code`, `has_incident`, `order_lines[]` (`order_line_id`, `order_line_state`, `product_sku`,
  `offer_sku`, `offer_id`, `product_title`, `quantity`, `price`, `shipped_date`, `received_date`, `refunds[]`,
  `cancelations[]`). **Verified.** **Observed:** `shipping_deadline` and `has_incident` on every order;
  `customer_debited_date` only once the customer is debited; `order_state_reason_code` and
  `order_line_state_reason_code` on most orders and lines; `shipped_date` and `received_date` only on lines that
  reached those states.
- `GET /shipments`: seek paging (`limit`, `page_token`, `next_page_token`, response `data[]`), filters `order_id`
  (repeated), `shipment_state_code` (repeated), `last_updated_from`/`to`. Shipment states `SHIPPING`,
  `READY_FOR_PICK_UP`, `SHIPMENT_PREPARED`, `SHIPPED`, `TO_COLLECT`, `RECEIVED`, `CANCELED`, `CLOSED`; customer debit
  status per shipment. **Verified.** **Observed:** `tracking` carries `carrier_code`, `carrier_name`,
  `tracking_number` and `tracking_url`; `next_page_token` is returned while more shipments exist.
- Customer data on orders (shown only when a connection opts in, ADR-0013): `customer` (`customer_id`, `firstname`,
  `lastname`, `shipping_address` and `billing_address` with `street_1`, `street_2`, `zip_code`, `city`,
  `country_iso_code` or `country`, `phone`) and `customer_notification_email`. **Verified** as documented fields.
  **Observed:** `customer_id`, names and the shipping and billing addresses on every order; addresses carry both
  `country_iso_code` and `country`; `phone` is optional; `customer_notification_email` can be absent from every
  order, so the customer block must not depend on it.

## Shops (S20), offers (P11, OF22)

- `GET /shops` (operator): `shop_ids`, `updated_since`, `paginate`, `max`, `offset`; shop state, grade, approval rate,
  offers count, premium, channels. **Verified.** **Observed:** `shop_state`, `date_created`, `last_updated_date`,
  `offers_count`, `premium` and `channels` on every shop; `approval_rate` only on some; `grade` can be absent from
  every shop.
- `GET /products/offers` (P11): `product_ids` (≤ 100), `offer_state_codes`, `all_offers`, `channel_codes`,
  `pricing_channel_code`, operator `shop_ids`; returns products with their offers (`offer_id`, `active`, `quantity`,
  `price`, `applicable_pricing`, shop fields, `inactivity_reasons`, `channels`). **Verified.**
- `GET /offers/{offer}` (OF22). **Verified.**

## Catalog model and reference data

- `GET /hierarchies` (H11: `hierarchy`, `max_level`), `GET /products/attributes` (PM11: `hierarchy`, `max_level`),
  `GET /values_lists` (VL11: `code`). **Verified**; attribute fields (`required`, `requirement_level`,
  `values_list`, `type_parameters`) **observed:** `required`, `requirement_level`, `hierarchy_code`, `variant` and
  `label_translations` on every attribute; `type_parameters` on about half; `values_list` only on list attributes.
- Reference data: `/locales` (L01), `/shipping/types` (SH12), `/shipping/carriers` (SH21), `/reasons` (RE01),
  `/offers/states` (OF61), `/channels` (CH11), `/additional_fields` (AF01). **Verified** as endpoints; response keys
  **observed** as `channels` (CH11) and `additional_fields` (AF01). Carriers may lack `standard_code`, reasons may
  lack `shop_right`, channels may lack `description`. **Observed.**

## Imports

- Product imports: `GET /products/imports` (P51: `last_request_date`, `status`, `shop_id`; returns
  `product_import_trackings[]`), `GET /products/imports/{import}` (P42), and two reports: P44
  `…/error_report` for lines that could not be integrated, and P47 `…/transformation_error_report` for a source
  file that could not be read. `has_error_report` and `has_transformation_error_report` say which exists; asking for
  one that does not exist answers 404. Statuses include
  `TRANSFORMATION_*`, `WAITING`, `RUNNING`, `SENT`, `COMPLETE`, `CANCELLED`, `FAILED`. **Verified.** **Observed:**
  the `product_import_trackings` key, and `has_error_report`, `has_transformation_error_report`,
  `transform_lines_read` and `transform_lines_in_error` on every import; `reason_status` absent on imports that did
  not fail. Report paths **verified** in the API reference; reading a report on a real instance **to-verify**.
- Offer imports: `GET /offers/imports/{import}` (OF02), error report OF03 (CSV or XLSX). **Verified.**
- Operator synchronisation imports for hierarchies (H02/H03), attributes (PM02/PM03) and value lists (VL02/VL03):
  paths `…/imports/{import}` and `…/imports/{import}/error_report`. **To-verify:** an instance whose catalog is set
  up once and rarely changed may have no such imports to read.

## Phase 6 APIs

Read in the operator, front and seller API references on the developer portal (the reference pages now ask for a
portal sign-in; the facts below are documented behaviour). Pages:
`https://developer.mirakl.com/content/product/mmp/rest/<seller|operator|front>/openapi3/<group>/<code>`.
**Verified** below means documented; nothing in this section has been observed on a real instance yet (P6-20).

### Messages (M10, M11)

- `GET /inbox/threads` (M11): threads on orders (`entity_type=MMP_ORDER`), offers (`MMP_OFFER`) and seller-operator
  conversations (`SELLER_OPERATOR`); filters `entity_type`, `entity_id` (comma list, needs `entity_type`, otherwise
  400), `updated_since`, `with_messages` (last 100 messages per thread), `channel_codes`; seller `shop_id`. Seek
  paging: `page_token`, response `data[]`, `next_page_token` absent on the last page. No page-size parameter is
  documented. **Verified.** **Observed:** `updated_since` must be a full date-time with seconds (and a colon in an
  offset); a date alone answers 400. The front API also filters by `customer_id`; not used (ADR-0013).
- `GET /inbox/threads/{thread_id}` (M10): one thread with `messages[]` (`id`, `body`, `date_created`, `from`
  (`type`, `display_name`), `to[]`, `attachments[]` (`id`, `name`, `size`)), `entities[]` (`type`, `id`, `label`),
  `topic` (`type`, `value`), `current_participants[]`, `authorized_participants[]`, `metadata`
  (`last_message_date`, `last_sender`, `shop_reply_needed_since`, `total_count`). **Verified.**
- Participant types include customer, shop and operator; an operator participant has no id. Attachments download
  through M13, which we never call. **Verified.** The old order-message API (M01, `GET /messages`) is deprecated.
- **To-verify:** thread ids are opaque strings (UUID-like); the exact participant type codes.

### Orders: incidents, refunds, cancellations, documents, custom fields (OR11, OR72, AF01, DO01)

- OR11 orders carry `has_incident`, `has_customer_message`, `has_invoice`, `fully_refunded`, `can_cancel`,
  `acceptance_decision_date`, `order_state_reason_label` and `order_additional_fields[]` (`code`, `type`, value).
  Lines carry `order_line_state_reason_code` and `_label`, `can_refund`, `refunds[]` (`id`, `amount`,
  `shipping_amount`, `quantity`, `reason_code`, `state`, `created_date`, `transaction_date`), `cancelations[]` (`id`,
  `amount`, `quantity`, `reason_code`, `created_date`) and `order_line_additional_fields[]`. **Verified.**
- An open incident is a line in state `INCIDENT_OPEN`, its reason in `order_line_state_reason_code`; reason codes
  and labels come from RE01 (`type` `INCIDENT_OPEN`). Incidents are opened by the customer or the operator and
  resolved by the shop or the operator. **Verified.** **To-verify:** whether a closed incident leaves a trace on the
  line.
- `GET /orders/documents` (OR72): `order_documents[]` with `id`, `order_id`, `type`, `file_name`, `file_size`,
  `date_uploaded`; filter `order_ids` (comma list). Files download through OR73, which we never call. Document type
  codes and labels: `GET /documents` (DO01, `entities=ORDER,SHOP`). **Verified.**
- Custom field definitions: `GET /additional_fields` (AF01, `entities=ORDER,ORDER_LINE,OFFER,SHOP`). The value of a
  custom field on an order is typed by `type`. **To-verify:** the value key per type (assumed `value`).

### Returns (RT11)

- `GET /returns` (RT11): returns with `id`, `rma`, `state`, `order_id`, `order_commercial_id`, `reason_code`,
  `rejection_reason_code`, `date_created`, `last_updated`, `return_lines[]` (`order_line_id`, `quantity`),
  `tracking` and `documents[]`; filters as repeated parameters: `return_id`, `return_state`, `order_commercial_id`,
  `order_line_id`, `return_rma`, plus `return_creation_date_from`/`_to` and `return_last_updated_from`/`_to`. Seek
  paging (`page_token`, `data[]`, `next_page_token`). **Verified.**
- **To-verify:** an instance without the returns feature answers 403 or 404 (handled as "not enabled"); the state
  codes (documented examples: `WAITING_ACCEPTANCE`, `IN_PROGRESS`).

### Offer, price and stock imports (OF02, OF04, PRI02, PRI03, STO02, STO03)

- `GET /offers/imports` (OF04): offer import trackings in `data[]` with `import_id`, `shop_id`, `status`,
  `reason_status`, `mode`, `origin`, `date_created`, `lines_read`, `lines_in_success`, `lines_in_error`,
  `lines_in_pending`, `offer_inserted`, `offer_updated`, `offer_deleted`, `has_error_report`; filters `start_date`,
  `end_date`, `status`, `mode`, `origins` (repeated); seek paging. **Verified** in the seller API; operator access
  **to-verify**.
- `GET /offers/pricing/imports` (PRI02): price import trackings in `data[]` (`import_id` is a string here,
  `status`, `reason_status`, `origin`, `lines_in_success`, `lines_in_error`, `offers_updated`, `offers_in_error`,
  `has_error_report`); filters `import_id` (list), dates, `status`, `origins`; seek paging. Error report: PRI03
  `…/{import_id}/error_report`, CSV. Mirakl recommends polling a running import no more than every five minutes.
  **Verified** (seller). **Observed:** an operator must send `shop_id`, otherwise 400; with it the list answers. Whether
  PRI03 needs it too is **to-verify**.
- `GET /offers/stock/imports/{import_id}/status` (STO02) for one stock import (`status`, `lines_in_success`,
  `lines_in_error`, `has_error_report`); error report STO03, CSV. No list of stock imports is documented.
  **Verified** (seller).
- **To-verify:** whether `import_id` in PRI02 is sent as a repeated parameter or a comma list.

### Offer exports (OF21, OF51, OF52/OF53)

- Seller: `GET /offers` (OF21) lists the shop's own offers, offset paging (`max`, `offset`, `total_count`), filters
  `offer_state_codes`, `sku`, `product_id`. **Verified.**
- `GET /offers/export` (OF51) returns offers as CSV. With `last_request_date` it returns offers changed since then,
  deleted and inactive ones included; without it, every active offer (the whole marketplace for an operator).
  Filters `channel_codes`, `include_inactive_offers`. **Verified.** We always send a date and cap the rows read.
- The asynchronous export starts with a `POST` (OF52) and is polled with OF53: out of reach while v1 is GET-only
  (ADR-0010). MCP Tasks (P8-10, ADR-0030) run the synchronous GET export in the background; OF52 stays unused.

### Shops: documents and KPIs (S20, A01, S30)

- `GET /shops/documents` (S30): `shop_documents[]` with `id`, `type`, `file_name`, `date_uploaded` (the operator
  API adds `shop_id`); operator filters `shop_ids`, `include_deleted`, `updated_since` (at most 90 days back). Files
  download through S31, which we never call. **Verified.**
- Shop KPIs are fields of the shop (S20 for the operator, A01 for the seller): `approval_rate`, `approval_delay`
  (seconds), `order_messages_response_delay` (seconds), `grade`, `evaluations_count`, `offers_count`,
  `orders_count`, `shop_state`, `closed_from`/`closed_to`, `suspension_type`, `kyc.status`. **Verified.**
  **Observed** (Phase 0): `grade` and `approval_rate` can be absent. A01 also returns bank and billing details,
  which no tool shows.
- No public list of shop evaluations (per-order evaluations exist: OR51) is used; KPIs come from the shop fields.

### Accounting documents (IV01)

- `GET /invoices` (IV01): accounting documents with `invoice_id` (or `id` for a draft), `type`, `state`,
  `date_created`, `issue_date`, `due_date`, `shop_id`, `shop_name`, `currency_iso_code`, `total_amount_excl_taxes`,
  `total_amount_incl_taxes`, `payment` (`state`, `transaction_date`), `issuing_user` (`type`); filters `start_date`,
  `end_date`, `type` (default `AUTO_INVOICE`), `states`, `payment_status`, `currency`, operator `shop` (one shop
  id); offset paging. **Verified.** Download (IV02) and payments are out of scope (ADR-0017).

### Promotions (PR01)

- `GET /promotions` (PR01) exists for operators and sellers (states, types, dates, offset paging). **Verified.** Not
  used in Phase 6.

## Phase 7 write APIs, wave 2 and 3 (M12, OR62, OR63, OF24)

Source: the public Mirakl developer portal (developer.mirakl.com). The portal asks for a sign-in when a page is fetched
by a script, so these points come from its published descriptions as recalled, not from a fresh read, and are **to
verify** on a writable instance (P7-09). Confidence is stated per point.

- **M12, reply to a thread.** `POST /inbox/threads/{thread_id}/message`, `multipart/form-data` with a JSON part named
  `message_input` holding the text (`body`), the recipients (`to`, objects with a `type` of OPERATOR, SHOP or CUSTOMER)
  and optionally a topic; files are further parts (not used here). Answers 201 with the new message. Confidence:
  medium-high.
- **OR62 and OR63, open and close an incident.** `PUT /orders/{order_id}/lines/{line_id}/open_incident` and
  `.../close_incident`, JSON body with a `reason_code` taken from the reasons list (RE01) whose type is INCIDENT_OPEN or
  INCIDENT_CLOSE. The line states are INCIDENT_OPEN and, after closing, INCIDENT_CLOSED. Which line states accept an
  incident is not stated precisely: the tool refuses only lines clearly not shipped or already ended and lets Mirakl
  decide the rest. The exact paths are an assumption: confidence medium. The operator side is unverified.
- **OF24, update offers.** `POST /offers`, JSON body `{offers: [...]}`, seller API. An offer is identified by its shop
  SKU plus a product reference and type; every field is replaced, so a field not sent is reset. `update_delete` is
  `update` (never `delete` here). Fields used: shop_sku, product_id, product_id_type (assumed `MIRAKL_PRODUCT_SKU` when
  the offer read does not say), price, quantity, state_code and the optional fields the offer read returned under the
  same names. The names of the optional fields and of the product reference are an assumption: confidence low-medium.
  The call is asynchronous and answers an import id, tracked with OF02 (`get_import_status`, kind offers).

## Cloudflare platform limits (Phase 3)

Read in Cloudflare's public documentation in December 2026; they change, so the plan presets keep them in one place
(`apps/worker/src/plans.ts`) and the tests assert the figures. **Verified** unless marked.

| Limit | Workers Free | Workers Paid |
|---|---|---|
| CPU time per HTTP request | 10 ms | 30 s by default, 5 min at most (`limits.cpu_ms`) |
| Subrequests per invocation (`fetch` and calls to platform services such as D1) | 50 | 10,000 |
| D1 queries per Worker invocation | 50 | 1,000 |
| D1 rows read per day / written per day | 5 million / 100,000 | included monthly: 25 billion / 50 million, then billed |
| Memory per isolate | 128 MB | 128 MB |
| Simultaneous outgoing connections per request | 6 | 6 |

- Waiting for the network or the database does not count as CPU time; parsing, hashing and encrypting does.
- A D1 `batch()` counts as one query towards the per-invocation limit, and each statement in it counts for rows.
- The Workers limits page also lists a separate, higher allowance for subrequests to "internal services" on Free
  (1,000), while the D1 page states 50 queries per invocation on Free. The two pages disagree on whether the Free
  allowance of D1 queries and `fetch` calls is one pool, so the Free preset assumes they are one pool of 50
  (**to-verify** on a Free account).
- Rate Limiting binding (`ratelimits` in the configuration): `limit({ key })` answers `{ success }`; the period is 10 or
  60 seconds; counters are local to one Cloudflare location, cached on the machine and synchronised in the
  background, so the binding is permissive and eventually consistent and not an accounting system.
- Durable Objects with SQLite storage are declared with a `new_sqlite_classes` migration; the object's SQL API is
  synchronous (`ctx.storage.sql.exec`) and an object handles one request at a time. SQLite storage counts rows read and
  written like D1 on the Free and Paid plans.
- `ctx.waitUntil` keeps an HTTP invocation's work going for at most 30 seconds after the response is sent or the client
  disconnects, shared by every call of the request; unsettled promises are then cancelled. This is why the Worker offers
  no MCP Tasks (ADR-0030).
- Cache API: `put`, `match` and `delete` act only in the data center that runs the request (no tiered caching); it has
  no effect on `*.workers.dev` deployments, previews or the dashboard editor; `caches.open(name)` is a namespace apart
  from `caches.default`, which `fetch` shares; 50 calls per request on Free and 1,000 on Paid, from the subrequest
  quota; `put` honours `Cache-Control` and refuses 206 responses.

Sources: <https://developers.cloudflare.com/workers/platform/limits/>,
<https://developers.cloudflare.com/workers/runtime-apis/context/>,
<https://developers.cloudflare.com/workers/runtime-apis/cache/>,
<https://developers.cloudflare.com/d1/platform/limits/>, <https://developers.cloudflare.com/workers/platform/pricing/>,
<https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/>,
<https://developers.cloudflare.com/durable-objects/best-practices/access-durable-objects-storage/>.

## Order writes: OR21 and OR23 (Phase 7, wave 1)

What `decide_order_lines` and `update_order_tracking` assume, from the public developer portal
(<https://developer.mirakl.com/>). Every point is **to-verify** on a writable instance (P7-09).

- OR21 (`PUT /api/orders/{order_id}/accept`) takes `{ "order_lines": [{ "id", "accepted" }] }`, works only on an order
  in WAITING_ACCEPTANCE, and wants a decision for every line of the order; a missing decision is refused (error code
  `ORDER_LINE_ACCEPTANCE_DECISION_MISSING`). It answers 204 with no body. A refused line is cancelled. Not sure: the
  exact state each line moves to after acceptance (it depends on the payment flow), so the tool reads the order back
  instead of predicting it.
- OR23 (`PUT /api/orders/{order_id}/tracking`) takes a carrier and a tracking number: either `carrier_code`
  (a code from the SH21 carrier list) or `carrier_name` with an optional `carrier_url`, plus `tracking_number`; it
  answers 204. Fairly sure of the body, less sure of the states that accept it: the tool allows SHIPPING and SHIPPED
  and leaves anything else to be refused up front.
- The order (OR11) shows the current carrier and tracking in `shipping_carrier_code`, `shipping_company`,
  `shipping_tracking` and `shipping_tracking_url`; the plan uses them as the "before" values.

## Open questions for the spike

1. Which credential kinds each instance accepts for operator calls. Bearer tokens and OAuth client credentials:
   observed. Raw operator API keys: deprecated, not tested (no new key can be created).
2. 403 for a seller credential on an operator API, and the answer of a disabled API. Open (needs a seller key and
   an instance with an API turned off).
3. Rate-limit headers: none on successful responses (observed); the shape of a 429 is open and is not provoked on
   purpose.
4. Reading a product error report (P44 or P47) on a real instance, and the operator synchronisation import paths
   (H02/H03, PM02/PM03, VL02/VL03). Open.
5. Phase 6 APIs: operator access to STO02 (OF04 and, with `shop_id`, PRI02 answer: observed); the answer of RT11 on an instance without returns; the
   custom-field value key; the `import_id` encoding in PRI02. Open (P6-20).
