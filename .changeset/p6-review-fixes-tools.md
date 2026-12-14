---
"mirakl-bridge": patch
---

Phase 6 review fixes for the tools: customer-written text in threads and returns is hidden unless customer data is on; `list_offers` handles oversized and odd exports and refuses a shop filter it cannot apply; sellers cannot use shop filters on import lists; shop-name matches say when they are partial; `get_import_status` checks the import id and no longer hides authentication errors; `get_shop` degrades when shop documents are unavailable; `list_accounting_documents` no longer sends the undocumented `ALL` type; `list_threads` validates the next page token; stricter connection and date validators.
