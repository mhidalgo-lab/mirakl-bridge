# ADR-0013: Customer personal data is opt-in per connection

- Status: accepted
- Date: 2026-12-11

## Context

Orders carry customer personal data: names, addresses, phone numbers, a notification email. Support questions
("where is Robin's parcel?") need some of it, but showing it puts personal data into conversations with an AI
assistant and its provider, which teams must decide on deliberately (data protection, processing agreements).

## Decision

- Customer data is **hidden by default**. A connection shows it only when its configuration says so:
  `MB_CUSTOMER_DATA=true` in environment mode, `customerData: true` on a connection in `MB_CONFIG`. In file mode the
  environment variable is refused, so the setting is always per connection.
- What is covered: customer names, ids, addresses, phone numbers and the notification email, and **customer-written
  free text**: message bodies and thread topics in `list_threads` and `get_thread`, and the `description` of a return
  in `list_returns` and `get_order`. When customer data is off these are replaced by `(hidden: customer data off)`
  and a note says how to turn it on. Fail closed in threads: a name, id or message body shows only for a participant
  or sender of a known non-customer type (`SHOP`, `OPERATOR`); a missing or unknown type is treated as a customer,
  and a topic shows only when every participant is of a known non-customer type. Attachment names and counts,
  custom-field values and document file names are not covered and stay visible.
- When shown: `get_order` adds a `customers` block (customer id, name, notification email, shipping street, zip,
  city, country, phone; billing city and country) and `search_orders` adds `customer_id` and `customer_name`
  columns. Other tools never show it. `whoami` reports `customerData: shown|hidden`.
- Customer data is upstream data: it only appears inside `<untrusted-data>` blocks and in `structuredContent`, never
  in summaries, notes, errors or logs.
- The team server (phase 2) will add a per-person grant on top: a connection that allows customer data shows it only
  to people granted it.

## Consequences

The default is safe for any deployment. Turning it on is one visible setting per connection. Filtering orders by
customer is a separate, later addition.
