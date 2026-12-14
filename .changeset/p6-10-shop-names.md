---
"mirakl-bridge": minor
---

Accept `shop_name` wherever an operator tool takes a shop id (`search_orders`, `get_product_offers`, `list_offers`, `get_shop`, `list_product_imports`, `list_accounting_documents`). The name is matched against the shop list ignoring case and accents and cached per credential; an ambiguous name returns the candidates instead of guessing. Resolving a name can read the shop list (up to 2 requests), so these tools now declare a higher cost.
