# Pending decisions (phase 0)

Questions only the owner can answer. Each has a default the code already follows.

1. **Test instance for the live suite and the spike.** It must be one that may be used for an open-source project
   (a Mirakl-provided sandbox or a demo instance), never a client's. *Default:* the live suite stays off.
2. **GitHub organisation and MCP Registry name.** *Default:* `mhidalgo-lab/mirakl-bridge`,
   `io.github.mhidalgo-lab/mirakl-bridge`.
3. **Operator API keys vs tokens.** Whether to recommend raw operator API keys at all, or only tokens and OAuth.
   *Default:* all three are accepted; docs lead with tokens and OAuth for operators.
4. **Customer personal data.** Whether any v1 tool should show customer names or addresses. *Default:* no; ids,
   states, amounts and SKUs only.
5. **Release timing.** *Default:* after the spike (P0-02).
6. **Denylist in CI.** Whether to store private terms as a CI secret (`MB_DENYLIST`). *Default:* local only, plus
   maintainer review.
