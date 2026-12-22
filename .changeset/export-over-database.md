---
'mirakl-bridge': patch
---

`admin export --force` now replaces a file only once the new one is complete, and `admin export` and `admin import-sql`
refuse to write over the database (`MB_DATABASE`) or the files beside it.
