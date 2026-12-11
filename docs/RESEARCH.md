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
| Operator API key | `Authorization: <key>` (raw) | operator | to-verify per instance (some setups only allow tokens) |
| API token / operator token | `Authorization: Bearer <token>` | operator | verified |
| OAuth 2.0 client credentials | `POST` form `grant_type=client_credentials&client_id&client_secret` to `https://auth.mirakl.net/oauth/token`; then `Authorization: Bearer <access_token>` | operator | verified |

- The token response carries `access_token`, `token_type` and `expires_in` (about one hour). **Verified.**
- Test environments use a separate authentication host (`auth-test.mirakl.net`). **Verified.** Other hosts
  (`auth-preprod`, `auth-dev`) are **to-verify**.
- A seller user with access to several shops passes `shop_id` on calls. **Verified.**

## Rate limits and errors

- Mirakl documents call-frequency limits per API and answers 429 when they are exceeded; `Retry-After` may be sent.
  **Verified** (limits differ per API; exact values **to-verify** per instance).
- Errors come back as JSON with `message` and sometimes `errors[]` (`code`, `field`, `message`). **Verified**, exact
  shape varies per API.
- 401 is a missing or invalid credential; 403 a credential that may not call this API (often the wrong role). 404
  also covers APIs not enabled on the instance (for example multi-shipment). **To-verify** in detail.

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
  `cancelations[]`). **Verified**; `shipping_deadline` and `has_incident` presence **to-verify** per version.
- `GET /shipments`: seek paging (`limit`, `page_token`, `next_page_token`, response `data[]`), filters `order_id`
  (repeated), `shipment_state_code` (repeated), `last_updated_from`/`to`. Shipment states `SHIPPING`,
  `READY_FOR_PICK_UP`, `SHIPMENT_PREPARED`, `SHIPPED`, `TO_COLLECT`, `RECEIVED`, `CANCELED`, `CLOSED`; customer debit
  status per shipment. **Verified.** Tracking field names inside `tracking` **to-verify**.
- Customer data on orders (shown only when a connection opts in, ADR-0013): `customer` (`customer_id`, `firstname`,
  `lastname`, `shipping_address` and `billing_address` with `street_1`, `street_2`, `zip_code`, `city`,
  `country_iso_code` or `country`, `phone`) and `customer_notification_email`. **Verified** as documented fields;
  presence per instance and API version **to-verify**.

## Shops (S20), offers (P11, OF22)

- `GET /shops` (operator): `shop_ids`, `updated_since`, `paginate`, `max`, `offset`; shop state, grade, approval rate,
  offers count, premium, channels. **Verified**; field names **to-verify**.
- `GET /products/offers` (P11): `product_ids` (≤ 100), `offer_state_codes`, `all_offers`, `channel_codes`,
  `pricing_channel_code`, operator `shop_ids`; returns products with their offers (`offer_id`, `active`, `quantity`,
  `price`, `applicable_pricing`, shop fields, `inactivity_reasons`, `channels`). **Verified.**
- `GET /offers/{offer}` (OF22). **Verified.**

## Catalog model and reference data

- `GET /hierarchies` (H11: `hierarchy`, `max_level`), `GET /products/attributes` (PM11: `hierarchy`, `max_level`),
  `GET /values_lists` (VL11: `code`). **Verified**; attribute fields (`required`, `requirement_level`,
  `values_list`, `type_parameters`) **to-verify** per version.
- Reference data: `/locales` (L01), `/shipping/types` (SH12), `/shipping/carriers` (SH21), `/reasons` (RE01),
  `/offers/states` (OF61), `/channels` (CH11), `/additional_fields` (AF01). **Verified** as endpoints; response keys
  **to-verify** for CH11 and AF01.

## Imports

- Product imports: `GET /products/imports` (P51: `last_request_date`, `status`, `shop_id`; returns
  `product_import_trackings[]`), `GET /products/imports/{import}` (P42), error report P44. Statuses include
  `TRANSFORMATION_*`, `WAITING`, `RUNNING`, `SENT`, `COMPLETE`, `CANCELLED`, `FAILED`. **Verified**; the P44 path
  (`/error_report`) **to-verify**.
- Offer imports: `GET /offers/imports/{import}` (OF02), error report OF03 (CSV or XLSX). **Verified.**
- Operator synchronisation imports for hierarchies (H02/H03), attributes (PM02/PM03) and value lists (VL02/VL03):
  paths `…/imports/{import}` and `…/imports/{import}/error_report`. **To-verify.**

## Open questions for the spike

1. Which credential kinds each instance accepts for operator calls (raw API key vs token only).
2. The exact 403 vs 404 behaviour for disabled APIs (shipments, channels, additional fields).
3. Rate-limit headers, if any, besides `Retry-After`.
4. Field presence across platform versions for the fields marked to-verify above.
