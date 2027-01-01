---
id: P10-01
title: "Import preflight: check a file before it is imported"
status: todo
priority: high
depends: [P9-08]
adr: []
---

## Scope

Check a product or offer file against the instance's own rules before a person imports it: required attributes of the
category, types, value-list codes, duplicate identifiers, unknown columns. The answer names row, column, rule and, where
one value is clearly meant, a suggestion. Import triage (`report_import_triage`) explains a failure afterwards; this
avoids it.

Smallest useful version: product files (CSV), one category or several, read-only.

## Limits

- **The file never goes to Mirakl.** Sending catalog files stays a non-goal. Only the catalog model is read, through the
  operations that exist.
- No transformation code, expressions or remote addresses: the file is data.
- File content is untrusted: cell values only inside the envelope, like upstream text.
- Bounded: file size, rows, columns, errors listed. What was not checked is said (coverage).
- Nothing of the file is stored or logged.

## Open questions

- **How the file gets in.** Large files do not belong in tool arguments: they pass through the model. Candidates: a CLI
  command that reads a local file (first choice), a small inline sample as a tool argument, an upload in the panel. A
  tool argument with a local path would let injected text choose what is read, so it needs a fixed folder at least.
- Which rules Mirakl applies that the catalog model does not show (operator transformations, custom checks). To verify on
  a real instance; the answer must say "no problem found", never "will be accepted".

## Acceptance

- [ ] ADR: input path, limits, what the answer promises
- [ ] Compared with the error reports of real imports on a test instance
- [ ] Hostile test with poisoned cells; fuzzing of the parser; router cases
