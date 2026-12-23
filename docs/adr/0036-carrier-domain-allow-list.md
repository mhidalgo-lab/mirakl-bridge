# ADR-0036: An optional allow-list of carrier domains, and what a tracking address may look like

- Status: accepted
- Date: 2026-12-23

## Context

`update_order_tracking` (ADR-0024) takes a `carrier_url` with a carrier that is not in the marketplace's list. The
customer is given that address. Injected text can get an agent to propose a phishing page, and the approving person had
only their own reading of the address to stop it (THREAT_MODEL T77).

## Decision

**What an address may look like, always.** Printable ASCII without the backslash, `https`, and the authority as typed
is the host the URL parser finds (upper or lower case). An IP address is not a host here. So a host in another script has to be written in its punycode
form, and user names, percent-encoded hosts and numbers that read as another address are refused. This narrows what the
tool accepts.

**An allow-list, optional.** `MB_WRITE_CARRIER_DOMAINS` is a comma-separated list of domain names. When it is set, the
host of `carrier_url` must be one of them or a subdomain of one; otherwise the call is refused before any request. When
it is not set, any domain is accepted, as before. It is read on stdio, `serve` and the Worker and checked at start: a
value that is not a list of domain names stops the server, so a mistake never turns the list off. It applies to every
connection and workspace of the server. A carrier given by `carrier_code` has no address and is not affected.

## Consequences

- A team that knows its carriers can close T77 to their domains. The list does not judge what those domains serve.
- A public suffix such as `co.uk` is accepted as written and allows everything below it.
- Per-workspace lists are not offered.
