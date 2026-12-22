# ADR-0026: Back-office links from configured templates (Phase 8)

- Status: accepted
- Date: 2026-12-22

## Context

A person reading an answer often wants to open the order, offer, shop or import in the Mirakl back office. The back
office's page paths are not part of the public API documentation: no public source that states them was found on
2026-12-22, and no instance was available to check them. The repository owner decided: off by default, link templates
configurable, unverified patterns labelled as such.

## Decision

**No built-in pattern.** A guessed path shipped as a default would look like a fact. Whoever knows their back office
writes the path; the server ships none, so there is nothing of ours to label as verified or not. Each result that
carries a link says it comes from the server's setting and is not checked.

**Setting.** Path templates with the keys `order`, `offer`, `shop`, `product_import`, `offer_import`, holding
`{order_id}`, `{offer_id}`, `{shop_id}` or `{import_id}` exactly once. A key left out gives no link.

- `MB_BACKOFFICE_LINKS`, JSON by role, `{"operator":{...},"seller":{...}}`, in environment mode, `serve` and the
  Worker. The two back offices are different sites, so the role of the credential picks the set.
- `backofficeLinks` on a connection in `MB_CONFIG` (that role's keys only); the variable is refused there, as for
  customer data.
- On a team server the setting is deployment-wide and applies to every workspace's instance. No schema change.

**Templates** are paths only: they start with `/`, hold letters, digits and `. _ ~ - / ? & = # { }`, at most 200
characters, with no `//`, no `..` and no dot next to the placeholder. So no scheme, host, user name or encoded
character can be written. The URL is the instance address's origin plus the path, and is kept only if parsing it
gives the same text on the same origin. Ids follow the path rules of `buildUrl`; an id those refuse gets no link.
The server never requests a link.

**Where it appears.** Only in the single-record reads: `get_order` (each order returned), `get_offer`, `get_shop` and
`get_import_status` (product and offer imports). Lists and reports carry none, so no row is lost to make room. The id
is marketplace data (ADR-0008): the links are in their own `<untrusted-data source="back-office links">` block and in
`structuredContent.backofficeLinks` (`{id, url}`), never in the summary or a note; at most 20 per result. Records
outside a grant's shops are refused before any link is built. With no template the output is unchanged.

## Consequences

- Nothing works until someone writes the templates; `docs/guide/configuration.md` says how to find them.
- A wrong template gives links that do not open. Verification on a real instance stays open (P8-02).
- Instances of one team server whose back offices differ in paths cannot be configured separately.
