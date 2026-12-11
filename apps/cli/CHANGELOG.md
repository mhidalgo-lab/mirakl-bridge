# mirakl-bridge

## 0.1.0

### Minor Changes

- f06dadf: First release: a read-only MCP server for Mirakl marketplaces, for operators and sellers. It finds and explains
  orders, shipments, offers, shops, imports and the catalog model, over stdio with `npx mirakl-bridge`. Connect with a
  shop API key, an operator token or OAuth client credentials; customer personal data stays hidden unless a connection
  turns it on.

### Patch Changes

- 0e38e06: `get_import_status` for product imports now reads the source-file error report when that is the only report Mirakl
  has for the import (a file that could not be read), instead of asking for the line report and getting a 404. It no
  longer asks for a report the status says does not exist.
