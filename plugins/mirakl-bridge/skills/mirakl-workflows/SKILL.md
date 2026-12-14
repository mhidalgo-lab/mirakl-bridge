---
name: mirakl-workflows
description: How to answer questions about a Mirakl marketplace (orders and their states, shipments, seller offers, shops, the operator catalog model, product and offer imports) with the mirakl-bridge MCP tools. Use when the user asks where an order is, why it is stuck, why an offer is not buyable, why a seller's products were rejected, or what a Mirakl code means.
---

# Answering Mirakl questions

## Which tool

| Question | Tool |
|---|---|
| "Is this connected? Operator or seller? Which connections exist?" | `whoami` |
| "Which orders are waiting / late / have incidents?" | `search_orders` |
| "Show me order X" (lines, incidents, refunds, cancellations, custom fields, shipments; `include_documents`, `include_returns` for more) | `get_order` |
| "Why is order X stuck?" | `diagnose_order` |
| "Where are the parcels? Which shipments lack tracking?" | `list_shipments` |
| "Which returns are open, and why were items returned?" | `list_returns` |
| "Which sellers exist and how do they perform?" (operator) | `list_shops` |
| "How is shop X doing? KPIs, documents on file?" | `get_shop` |
| "Who sells product X, at what price and stock? Why is an offer inactive?" | `get_product_offers` |
| "Show offer 3001" | `get_offer` |
| "Which offers changed since yesterday?" / "List this shop's offers" | `list_offers` |
| "Which category codes exist?" | `list_hierarchies` |
| "Which attributes are required in category X?" | `list_product_attributes` |
| "Which values does list X allow?" | `list_value_lists` |
| "What does reason / carrier / channel code X mean?" | `list_reference_data` |
| "Which threads wait for a shop reply?" / "Messages about order X" | `list_threads` (`needs_reply`, `order_id`) |
| "Which orders are late or at risk?" (by shop, who must act) | `report_orders_at_risk` |
| "What changed since yesterday?" (daily summary, at most 7 days back) | `report_what_changed` (`updated_from`) |
| "What was said in this thread?" | `get_thread` |
| "Which invoices / credit notes does shop X have?" (only when accounting is on) | `list_accounting_documents` |
| "Which product / offer / price imports failed?" | `list_product_imports` with `kind` |
| "Why did import N fail?" (products, offers, prices, stocks) | `get_import_status` |
| "How is shop X doing?" / "Which shops need attention?" (operator) | `report_shop_health` (`shop_id` or `limit`) |
| "Which imports failed recently and why?" (grouped reasons, next step) | `report_import_triage` |

## Ids

- The number a customer quotes is usually the **commercial id**: one purchase, split into one **order** per seller.
- **Order ids** carry a seller suffix. When an order id is not found, try it as a commercial id.
- **Product SKUs** are the marketplace catalog SKUs; **offer SKUs** are each seller's own references. Offer ids are
  numbers.

## Debugging ladders

**Order stuck**
1. `diagnose_order` with the order or commercial id.
2. `WAITING_ACCEPTANCE` → the seller must accept; orders left too long are refused automatically.
3. `WAITING_DEBIT` / `WAITING_DEBIT_PAYMENT` → the operator's payment system has not confirmed the debit: look at the
   payment integration, not the seller.
4. `SHIPPING` past the deadline → the seller has not shipped. Shipped lines without shipments or tracking → the seller
   shipped outside the shipments flow.
5. Open incident → the customer reported a problem; the seller must answer it.

**Offer not buyable**
1. `get_product_offers` with `all_offers: true` and the channel if relevant.
2. Inactive with reasons → the reasons say why (stock, price, shop closed or suspended, dates).
3. No offer at all → the product SKU is wrong, the offer import has not been processed, or the offer is for another
   channel.

**Products rejected**
1. `list_product_imports` with `status: FAILED`, then `get_import_status` for the import.
2. For offer, price or stock files use `kind: offers`, `prices` or `stocks` (price and stock ids are text such as `pri-7002`; stocks have no list). An operator credential may be refused for these: try the shop's seller connection.
3. Group the error lines by message. Check the attributes with `list_product_attributes` (required, type, value list)
   and allowed values with `list_value_lists`.

## Prompts
The server offers workflow prompts that follow these flows: `shop-review`, `daily-operations`, `incident-follow-up`,
`catalog-import-help` (plus `investigate-order`, `investigate-import`, `orders-needing-attention`). When the report
tools (`report_*`) are granted the plan starts from them; otherwise it uses the basic tools above.

## Habits
- Start with `whoami` when results look empty or wrong: a seller credential only sees its own shop.
- Say which connection and role each finding comes from.
- Keep requests small: use filters and `limit`, and page with `cursor` only when asked.
