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

## Open questions for the spike

1. Which credential kinds each instance accepts for operator calls. Bearer tokens and OAuth client credentials:
   observed. Raw operator API keys: deprecated, not tested (no new key can be created).
2. 403 for a seller credential on an operator API, and the answer of a disabled API. Open (needs a seller key and
   an instance with an API turned off).
3. Rate-limit headers: none on successful responses (observed); the shape of a 429 is open and is not provoked on
   purpose.
4. Reading a product error report (P44 or P47) on a real instance, and the operator synchronisation import paths
   (H02/H03, PM02/PM03, VL02/VL03). Open.
