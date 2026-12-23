---
'mirakl-bridge': minor
---

`structuredContent` now holds the same rows as the text (ADR-0037). A list the text cuts is cut there too, and
`truncated` says for each such field how many rows are shown and how many there were. Paged tools continue with
`nextCursor` after the last row shown.
