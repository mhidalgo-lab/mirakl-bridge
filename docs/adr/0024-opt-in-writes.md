# ADR-0024: Opt-in writes, approved by a person (Phase 7)

- Status: accepted (supersedes ADR-0010 for the operations listed here)
- Date: 2026-12-19

## Context

ADR-0010 kept v1 read-only and promised writes later, behind preview, approval, audit and limits. Phase 7 brings the
first writes: the order flow (accept or refuse lines, tracking, shipment), message replies and incidents, and one
offer's price or stock. The repository owner decided the open questions (`docs/pending-decisions/phase-2.md`
decisions 3 and 6, and `docs/pending-decisions/phase-7.md`): all three waves ship; a person approves in the client
(MCP elicitation) or on the team server's panel; there is no writable test instance yet, so every write ships
**experimental** behind its own switch until P7-09 verifies it on one.

An agent can be steered by text it reads (THREAT_MODEL T1). A write must therefore never depend on the agent's
judgement alone: a person sees the exact change and approves that one attempt, out of the agent's reach.

## Decision

**What may be written.** Only these operations, each through a typed operation (ADR-0007, now `PUT` or `POST` with a
typed body besides `GET`):

| Tool | Operation | Roles | Kind |
|---|---|---|---|
| `decide_order_lines` | OR21 `PUT /orders/{order_id}/accept` | seller, operator | destructive (a refused line is cancelled) |
| `update_order_tracking` | OR23 `PUT /orders/{order_id}/tracking` | seller, operator | write |
| `confirm_order_shipment` | OR24 `PUT /orders/{order_id}/ship` | seller, operator | write |
| `reply_to_thread` | M12 `POST /inbox/threads/{thread_id}/message` | seller, operator | write |
| `open_order_incident` | OR62 `PUT /orders/{order_id}/lines/{line_id}/open_incident` | seller, operator | write |
| `close_order_incident` | OR63 `PUT /orders/{order_id}/lines/{line_id}/close_incident` | seller, operator | write |
| `update_offers` | OF24 `POST /offers` | seller | write |

Refunds, cancellations, payments, offer deletion, product and shop changes and every file import stay out until a
later ADR brings them in. The operator side of OR21 to OR24, OR62 and OR63 is documented on the public portal but
unverified; an instance that refuses answers with Mirakl's own 403.

**Switches, all off by default.** A write tool is served only when every level allows it:
- stdio: `MB_WRITES=true` (environment mode) or `writes: true` on a connection in `MB_CONFIG` (the environment variable
  is refused with `MB_CONFIG`, as for customer data), **and** `MB_WRITES_EXPERIMENTAL=true` while writes are
  experimental;
- team server: `MB_WRITES=true` and `MB_WRITES_EXPERIMENTAL=true` for the deployment; `writes` and
  `writesExperimental` on the workspace; `writes` on the grant; and a token that may write (below). Turning a switch on
  is owner-only, as for accounting; an admin can only turn one off.

The `writes` group is never listed in `MB_GROUPS`, workspace or grant groups: like `accounting`, it is served when its
switches are on. `whoami` reports `writes: on|off`, the approval route and the remaining write allowance.

**Tokens.** OAuth tokens carry the scope `mirakl:read` and, only when the client asked for it and the person ticked
an unticked box on the consent page, `mirakl:write`. Consent is never remembered. A read-only OAuth token does not list
write tools (amended during the Phase 7 review: an agent should not be offered tools it cannot use); a client that calls
one that a new consent would offer gets HTTP 403 with `WWW-Authenticate: Bearer error="insufficient_scope",
scope="mirakl:read mirakl:write"`, so it steps up through a new authorization instead of reconnecting. A token that may
write is inert while any switch is off and writes again when it is back on; revoking the device ends it. Device
tokens (`mbd_`) are read-only unless made with `writes`; a read-only device token does not see write tools.

**The pipeline.** Every write tool is a `WriteToolDefinition`: the registry refuses a write tool without a `plan`
(validation and the reads that build the preview), a declared operation and the experimental flag while it applies,
and the core runner is the only code that sends its request. One call goes through:
1. **Plan.** Validate the arguments, read the current state (GET), refuse a change Mirakl would refuse (wrong order
   state, unknown line), and build the exact request (operation, path, body) and a preview: the state before and
   after, in our words, with upstream values quoted. Shop scope (ADR-0018) applies as for reads.
2. **Propose.** A pending write is stored (team server: in storage; stdio: in memory) with a random id, the caller
   (person, token, workspace, connection), the tool, the request, a SHA-256 fingerprint and an expiry of 10 minutes.
   The fingerprint covers the canonical request (tool, connection, credential, instance, operation, path, query, body)
   and what the person is shown (the changes and the extra confirmations). At most 5 proposals wait for an answer per
   person (stdio: per process). Nothing is charged and nothing is sent.
3. **Approve.** A person approves that one pending write:
   - **client**: an MCP form elicitation (`input_required`, protocol 2026-07-28; the SDK's shim serves 2025-era
     stdio sessions) shows the preview and asks for `approve: true`; risky changes (below) add their own
     confirmation fields;
   - **panel**: a signed-in page `/account/approvals/<id>` shows the same preview to the person who owns the token
     (CSRF, the session's person must match). Clients that can take a URL elicitation are sent there; others get the
     link and an `approval_id` in the tool result and call the tool again with it after the person approves.
   Each workspace chooses `approvalPolicy`: `panel` (default) or `client` (elicitation when the client can, the panel
   otherwise). stdio has no panel: a client that cannot elicit cannot write, and `whoami` says so in advance.
   Approving charges the daily allowances (both, in one step; refused when either is used up).
4. **Execute.** The runner plans again and refuses if the fingerprint differs from the approved one (the arguments
   changed, or the marketplace moved so the preview would differ). It then claims the approval (approved → executing,
   one guarded write) and writes the **intent** audit row in the same step (no row, no request), sends exactly one request (writes are never
   retried), and records the **outcome**: `ok`, `error` (Mirakl refused; nothing changed) or `unknown` (timeout,
   network failure or 5xx after sending: the agent must read the state back before trying again). The approval is
   used up whatever the outcome.
5. **Read back** (optional, when the budget allows): one GET that shows the state after the write.

A decline, a cancelled elicitation or an expired pending write sends nothing and charges nothing. An approval is
bound to one attempt: it cannot be replayed, used by another person or token, or used for another request.

**Risky changes.** `update_offers` changes at most 10 offers per call. A price change above
`MB_WRITE_PRICE_CHANGE_PCT` (default 20 %) or a quantity going to zero is flagged in the preview and needs its own
confirmation field (`MB_WRITE_PRICE_CHANGE_PCT` is 1 to 50, so a deep cut always asks). OF24 replaces every field of
an offer: the tool reads the offer (OF22), sends back the known fields it read with only price, quantity or state
replaced (the base price, never an applicable or discounted one), refuses an offer whose required fields it cannot
rebuild, never sends `delete`, and says in the preview and the description that other fields may be reset by Mirakl.
The import id OF24 returns is shown; `get_import_status` tracks it. With 10 offers a call can cost 11 requests: on the
Worker's Free plan, whose write ceiling is 4, `update_offers` is hidden and `whoami` says why.

**Reply text.** `reply_to_thread` shows the reply verbatim in the approval and sends exactly that text: a reply the
approval could not show as sent (control, bidirectional or zero-width characters, carriage returns, envelope markers)
is refused before anything is proposed. A customer recipient needs the customer-data switch.

**Limits** (P7-04). Approved writes per grant per day (`MB_WRITE_LIMIT_GRANT`, default 20) and per deployment per day
(`MB_WRITE_LIMIT_DEPLOYMENT`, default 200), kept in storage; stdio has one in-memory allowance per process
(`MB_WRITE_LIMIT`, default 20). Only answered approvals are charged. The remaining allowance is shown in the preview and
by `whoami`.

**Audit.** Team server rows of kind `write`: `write.proposed`, `write.approved` or `write.declined` (with the route,
client or panel), `write.intent` (fail closed, before the request) and `write.outcome`. They hold the tool, operation
code, pending id, fingerprint, person, token and workspace: names, ids and counts, never message text or values. The
pending write is deleted 24 hours after it ends. The text it holds (summary, preview, notes, confirmations and request,
so possibly reply text) is removed earlier (amended in Phase 9): by the statement that declines it or records its
outcome, and for one that only expired by the next purge. The ids, tool, operation, fingerprint, targets and outcome
stay until the row is deleted. stdio writes the same events to its log on stderr.

**Experimental.** Until P7-09 passes, every write tool's description starts with "Experimental (unverified on a real
Mirakl instance)" and every approval says so; removing the label for a verified write needs a changeset.

**Rendering.** Preview text never lets upstream text pass as ours: in tool results it is inside the envelope
(ADR-0008); in elicitation messages, which clients show as plain text, upstream values are quoted, stripped of control
and bidirectional characters, cut to a length, and introduced as marketplace values; on the panel page they are HTML
escaped. A value that looks like an envelope tag is shown as text.

## Consequences

AGENTS.md hard rules 2 and 9 change in the same change. Writes stay off in every default configuration, and a
compromised agent alone cannot write: it needs a person's approval for each attempt. Approval in the client trusts the
client to show the elicitation honestly; workspaces that do not trust their clients keep the `panel` policy. Mirakl
offers no idempotency key, so an `unknown` outcome can be resolved only by reading back. Writes are unverified until a
writable instance exists (P7-09).
