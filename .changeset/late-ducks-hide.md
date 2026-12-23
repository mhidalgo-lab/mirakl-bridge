---
'mirakl-bridge': patch
---

Hardening of untrusted text and input:

- Characters a person cannot see (tag characters, variation selectors, filler letters, zero-width and others) are
  removed from what is read, written out in write approvals and refused in what a write sends. Emoji sequences and the
  joiners of Persian and Indic text are kept.
- Look-alikes of the untrusted-data marker written with accents, invisible characters, other dashes or full-width
  letters are neutralised. Letters of other scripts are not covered.
- OAuth codes, tokens and client secrets are redacted from log text, percent-encoded ones included.
- A client metadata address whose host a URL parser reads as an IPv4 address, or cannot read, is refused.
