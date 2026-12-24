# ADR-0037: `structuredContent` holds the same rows as the text

- Status: accepted
- Date: 2026-12-23
- Amends: ADR-0008

## Context

The text of a result is capped (at most `MB_MAX_OUTPUT_ROWS` rows per block, and a character cap) and says when it
cut. `structuredContent` was not: a list there held every row, up to what Mirakl sent. ADR-0008 says that both kinds of
client get the same facts, and a large result cost a structured client far more context than a text client.

## Decision

- `shapeResult` cuts each top-level list of `structuredContent` that is also a block of the text at the row where the
  text stops. No tool does it for itself.
- `structuredContent.truncated` is then present: an object with one entry per cut field, `{ "shown": n, "total": m }`.
  `total` is the number of rows the result had before the cut, not Mirakl's total (`totalCount` stays as it was).
  The note in `notes` and in the text says the same, and `_meta["mirakl-bridge/result"].truncated` is true.
- A paged tool's `nextCursor` continues after the last row shown, so following it loses nothing. This also holds for the
  tools that page with a Mirakl page token: the cursor then carries the token of the same page and how many of its rows
  were already shown, and the next call reads that page again.
- A tool that does not page says to narrow the search.
- MCP Apps views (ADR-0033) say which lists were cut.

## Consequences

- A structured client no longer receives rows beyond the cap. For the tools without a cursor (catalogue and reference
  lists, `get_order` details, the import list of `report_import_triage`) the rest is reached only with a narrower call,
  or a higher `MB_MAX_OUTPUT_ROWS`. Text clients already had this limit.
- A page read again for its remaining rows costs one more request, and rows may shift if the data changes meanwhile,
  as with offset paging.
- A cursor from an earlier version stays valid.
