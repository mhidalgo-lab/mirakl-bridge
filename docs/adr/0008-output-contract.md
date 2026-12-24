# ADR-0008: Output contract and untrusted-data envelope

- Status: accepted
- Date: 2026-12-11

## Decision

Tools return through `shapeResult`: a one-line summary and notes written by us, then data blocks each wrapped in
`<untrusted-data id="<random>" source="…">`, plus `structuredContent` and `_meta["mirakl-bridge/result"]`.
Upstream text never appears outside a block; only codes matching a strict pattern (states, reason codes) may appear
in summaries. Formats: auto, table, csv, json, with row and character caps that say when they cut.

Amended by ADR-0037: the lists of `structuredContent` are capped like the text.

## Consequences

Clients that read only text and clients that read structured content get the same facts. The hostile tests hold
every tool to the contract.

## Amendment (P6-20), 2026-12-18

`structuredContent` carries the same facts as the text, but not inside an envelope: it is JSON, and its shape does not
change. Instead `shapeResult` cleans every string in it, at any depth, the way the enveloped text is cleaned: control,
bidirectional and zero-width characters are removed and look-alikes of the envelope marker are neutralised. Keys,
numbers, booleans and our own `notes` are left alone. `_meta["mirakl-bridge/result"]` carries `structuredUntrusted: true`
whenever a result has structured content, to say that its string values come from the marketplace. Clients that feed
structured content to a model must treat it as data, never as instructions. The hostile and composite tests scan
`structuredContent` of every tool as well as the text.
