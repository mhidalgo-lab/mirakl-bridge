---
"mirakl-bridge": patch
---

`search_orders`, `list_returns`, `list_shipments` and `list_accounting_documents` refuse a date range that ends before it
starts (`MB_INPUT_INVALID`, naming both arguments) before asking Mirakl. The panel's audit filters say which field is
wrong.
