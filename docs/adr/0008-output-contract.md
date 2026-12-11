# ADR-0008: Output contract and untrusted-data envelope

- Status: accepted
- Date: 2026-12-11

## Decision

Tools return through `shapeResult`: a one-line summary and notes written by us, then data blocks each wrapped in
`<untrusted-data id="<random>" source="…">`, plus `structuredContent` and `_meta["mirakl-bridge/result"]`.
Upstream text never appears outside a block; only codes matching a strict pattern (states, reason codes) may appear
in summaries. Formats: auto, table, csv, json, with row and character caps that say when they cut.

## Consequences

Clients that read only text and clients that read structured content get the same facts. The hostile tests hold
every tool to the contract.
