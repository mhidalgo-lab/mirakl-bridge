# Rules that combine inputs

Each argument of a tool and each field of an admin API body is checked alone by its schema
([tool reference](tools.md), [admin API](admin-api.md)). This page lists the rules that depend on **more than one**
input, or on an input together with the caller, the connection or a stored record. Every rule is enforced on the
server, before any change. Taken from the code; two tests keep parts of the list honest
(`packages/http-app/test/input-rules.test.ts`, `packages/http-app/test/admin-api-docs.test.ts`).

## 1. Tools

A refused combination is `MB_INPUT_INVALID` unless another code is named.

### Every tool

| Rule | Code |
|---|---|
| The tool must support the role of the chosen `connection` | `MB_ROLE_UNSUPPORTED` |
| A `cursor` is accepted only by the same tool, with the same connection and filters as the call that returned it | `MB_CURSOR_INVALID` |
| With a shop allowlist on the grant, a shop id outside it is refused | `MB_SHOP_NOT_GRANTED` |
| With a shop allowlist, a single record of another shop, or without a shop, is answered as not found | `MB_NOT_FOUND` |
| With an allowlist of several shops, a call that filters by one shop needs `shop_id` | |
| With an allowlist of more than 100 shops, a call that filters by several must name up to 100 of them | |
| `list_returns`, `list_shipments` and `list_threads` are refused on a connection with a shop allowlist | `MB_TOOL_DISABLED` |

### Operator-only arguments

A seller connection is refused these (`MB_ROLE_UNSUPPORTED`), before any request.

| Tools | Arguments |
|---|---|
| `search_orders` | `commercial_ids`, `shop_ids`, `shop_name`, `product_skus` |
| `get_order`, `diagnose_order` | `commercial_id` |
| `get_shop` | `shop_id`, `shop_name` |
| `get_product_offers`, `list_offers` | `shop_ids`, `shop_name` |
| `list_product_imports`, `list_accounting_documents` | `shop_id`, `shop_name` |
| `report_import_triage`, `get_import_status` | `shop_id` |
| `report_orders_at_risk`, `report_what_changed` | `shop_ids` |

`report_shop_health` as a whole needs an operator. So does `get_import_status` with `kind` `hierarchies`, `attributes`
or `value_lists`.

### Fields that exclude or require each other

| Tools | Rule |
|---|---|
| `search_orders`, `list_offers`, `get_product_offers` | `shop_name` or `shop_ids`, not both |
| `get_shop`, `list_product_imports`, `list_accounting_documents`, `report_shop_health` | `shop_name` or `shop_id`, not both |
| the seven tools above | `shop_name` needs the caller to hold `list_shops` (`MB_TOOL_DISABLED`) |
| `get_order`, `diagnose_order` | exactly one of `order_id` and `commercial_id` |
| `get_shop` | an operator connection needs `shop_id` or `shop_name` |
| `list_threads` | `order_id` or `offer_id`, not both; a `kind` sent with one of them must match it |
| `list_product_imports` | no `cursor` with `kind` `products` (`MB_CURSOR_INVALID`) |
| `get_import_status` | `import_id` must be all digits unless `kind` is `prices` or `stocks`; `shop_id` only with `kind` `prices` |
| `list_product_imports`, `get_import_status`, `report_import_triage` | with `kind` `prices`, an operator connection needs `shop_id` (or `shop_name` on `list_product_imports`) |
| `list_offers` | an operator connection needs `updated_from` |
| `list_accounting_documents` | the connection must have accounting on (`MB_TOOL_DISABLED`) |

### Date ranges

Dates are ISO 8601; a date-time without a zone is UTC. A range that ends before it starts is refused before any request
(`MB_INPUT_INVALID`, naming both arguments). For that check a `_to` without a time counts as its whole day, so a range
inside one day passes; `report_what_changed` is stricter, as its row says.

| Tool | Arguments | Rule |
|---|---|---|
| `report_what_changed` | `updated_from`, `updated_to` | `updated_from` required, at most 7 days back (one hour more when paging); `updated_to` after `updated_from` (a date alone is its first instant); both real dates |
| `list_offers` | `updated_from` | at most 30 days back; a real date |
| `report_import_triage` | `updated_from` | a real date; older than 30 days is **moved up** to 30 days, not refused |
| `search_orders` | `created_from`, `created_to`, `updated_from`, `updated_to` | each `_to` not before its `_from`; a `_to` without a time is sent as the last second of its day |
| `list_returns` | `created_from`, `created_to`, `updated_from`, `updated_to` | each `_to` not before its `_from`; a `_to` without a time is sent as the last second of its day |
| `list_shipments` | `updated_from`, `updated_to` | `updated_to` not before `updated_from`; sent as its last second when it has no time |
| `list_accounting_documents` | `created_from`, `created_to` | `created_to` not before `created_from`; sent as its last second when it has no time |

A date in the right format that does not exist (month 13, 30 February, 25:00) is refused by every tool before any request.

### Write tools (experimental)

Checked when the change is planned; nothing is sent when one fails.

| Tool | Rule |
|---|---|
| all | an `approval_id` is good only for the same change: the request and the preview planned from the arguments and the marketplace as it is now must equal the approved ones (`MB_APPROVAL_INVALID`); the checks below run again first |
| `update_offers` | each offer needs `price`, `quantity` or `state_code`; no `offer_id` twice; every offer in the call must change at least one value |
| `decide_order_lines` | exactly one of `accept_all: true`, `refuse_all: true` and `lines`; `lines` decides every line of the order once; the order waits for acceptance |
| `update_order_tracking` | exactly one of `carrier_code` and `carrier_name`; `carrier_url` only with `carrier_name`, and on an allowed domain when `MB_WRITE_CARRIER_DOMAINS` is set; the order is `SHIPPING` or `SHIPPED` |
| `confirm_order_shipment` | the order is `SHIPPING` |
| `open_order_incident`, `close_order_incident` | the line is of that order and in a state that takes the change; `reason_code` is of the matching reason type |
| `reply_to_thread` | `CUSTOMER` in `to` needs customer data on for the connection |

## 2. Admin API

The panel runs the same operations. A rule written into the request's schema answers 400: "send at least one field",
`clientId` against `authKind`, and the shape of each field. Every other rule below answers 422, whether it depends on a
stored record (a grant, a workspace's mode) or only on the request and the server (the role a token is for, a `before`
in the future). A role rule answers 403.

### Bodies

| Endpoint | Rule or refusal |
|---|---|
| `PATCH /users/:id`, `/workspaces/:id`, `/grants/:id` | send at least one field to change |
| `POST /instances` | `tokenUrl`: send either environment or tokenUrl, not both |
| `POST /credentials` | `clientId`: is required for oauth2; only applies to oauth2 |
| `POST /credentials` | `authKind` `oauth2` is for role `operator` only; `shopId` is for role `seller` only |
| `POST /workspaces`, mode `stored` | `credentialId`: is required for a stored workspace; the credential belongs to another instance; no credential has that id (a personal key counts as none) |
| `POST /workspaces`, mode `stored` | `role`: must match the credential role (leave it out for a stored workspace) |
| `POST /workspaces`, mode `pass-through` | `mode`: pass-through workspaces are off on this server (`MB_PASS_THROUGH`); `credentialId`: a pass-through workspace has no stored credential; `role`: is required for a pass-through workspace |
| `POST /workspaces`, mode `personal` | `credentialId`: a personal workspace has no stored credential; `role`: is required for a personal workspace |
| `POST /grants`, `PATCH /grants/:id` | `shopIds`: a shop allowlist only applies to operator workspaces |
| `POST /tokens`, kind `admin` | `workspaceId`: an admin token is not for a workspace; `userId`: only an owner or an admin can hold an admin token |
| `POST /tokens`, kind `device` | `workspaceId`: is required for a device token; `userId`: the user has no grant on that workspace |
| `POST /tokens` | `writes`: only a device token may write; the user's grant does not allow writes |
| `POST /tokens` | `userId`: the user is disabled; `name`: must not contain control or format characters |
| `POST /audit/purge` | `before`: must not be in the future |
| `PUT`, `DELETE /workspaces/:id/grants/:user/key` | `workspaceId`: is not a personal workspace; `userId`: the user has no grant on that workspace |

Every body that names another record also refuses an id that does not exist: `instanceId`: no instance has that id;
`workspaceId`: no workspace has that id; `userId`: no user has that id.

There is one date input in a query, `since` of `GET /audit`, and one in a body, `before`. No admin API input is a range.
The panel's audit viewer and its CSV export take one (`from`, `to`): a `to` date before the `from` date is refused.

### Rules that depend on who asks

| Rule | Needs |
|---|---|
| Create an `admin` or `owner`; change the role of, disable, rename or unbind one (renaming yourself excepted) | owner |
| Turn on `customerData`, `accounting`, `writes`, `writesExperimental`, or `approvalPolicy: client` | owner |
| An admin token, a device token or a token revocation for another person's admin access | owner |
| A device token for another person | owner; never on a `personal` workspace |
| The last enabled owner is demoted, disabled or erased | refused (409) |
