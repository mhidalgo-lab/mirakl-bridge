// SPDX-License-Identifier: Apache-2.0
// get_order: what happened to each seller order, in time order, from the dates the result carries.

/** `2026-01-02 03:04 UTC`, or the text as received when it is not a date. */
function when(iso) {
  const t = typeof iso === 'string' ? Date.parse(iso) : Number.NaN;
  if (Number.isNaN(t)) return undefined;
  return { time: t, label: `${new Date(t).toISOString().slice(0, 16).replace('T', ' ')} UTC`, iso };
}

const present = (v) => v !== undefined && v !== null && v !== '';

/** Our label and one upstream field in its own isolate; nothing when the field is absent. */
const field = (label, v, unit) =>
  present(v) ? [label, value(v), ...(present(unit) ? [' ', value(unit)] : [])] : [];

const join = (...groups) => groups.filter((g) => g.length > 0).flatMap((g, i) => (i === 0 ? g : [' ', ...g]));

/** The dated events of the rows `mine` picks. A row that is itself an event is kept when it has no date. */
function eventsOf(data, mine, currency) {
  const events = [];
  const add = (date, kind, parts) => events.push({ at: when(date), date, kind, parts });
  const addDated = (date, kind, parts) => {
    if (present(date)) add(date, kind, parts);
  };
  const own = (rows) => rowsOf(rows).filter(mine);
  for (const o of own(data.orders)) {
    addDated(o.created, 'Order', ['Created']);
    addDated(o.customer_debited, 'Payment', ['Customer debited']);
    addDated(o.shipping_deadline, 'Deadline', ['Shipping deadline']);
    addDated(o.updated, 'Order', ['Last updated']);
  }
  for (const l of own(data.lines)) {
    addDated(l.shipped, 'Line shipped', [value(l.line_id)]);
    addDated(l.received, 'Line received', [value(l.line_id)]);
  }
  for (const s of own(data.shipments)) {
    add(s.created, 'Shipment created', [value(s.shipment_id)]);
    addDated(
      s.shipped,
      'Shipment shipped',
      join(field('', s.shipment_id), field('', s.carrier), field('', s.tracking_number)),
    );
  }
  for (const r of own(data.refunds))
    add(
      r.created,
      'Refund',
      join(
        field('Line ', r.line_id),
        field('amount ', r.amount, currency),
        field('shipping amount ', r.shipping_amount, currency),
        field('', r.state),
        field('', r.reason_code),
      ),
    );
  for (const c of own(data.cancellations))
    add(
      c.created,
      'Cancellation',
      join(field('Line ', c.line_id), field('amount ', c.amount, currency), field('', c.reason_code)),
    );
  for (const r of own(data.returns))
    add(
      r.created,
      'Return',
      join(field('Return ', r.return_id), field('', r.state), field('', r.reason_code)),
    );
  // Undated (or unreadable) entries go last, in the order they were listed.
  return events.sort((a, b) => (a.at?.time ?? Number.MAX_VALUE) - (b.at?.time ?? Number.MAX_VALUE));
}

function item(event) {
  const time = el('time', 'muted', event.at ? event.at.label : value(event.date));
  if (event.at) time.dateTime = new Date(event.at.time).toISOString();
  return el('li', '', el('div', '', time), el('span', 'kind', `${event.kind}: `), ...event.parts);
}

/** The timeline and open incidents of the rows `mine` picks. */
function entries(data, mine, currency, none) {
  const events = eventsOf(data, mine, currency);
  const incidents = rowsOf(data.incidents).filter(mine);
  const timeline = list('ol', 'timeline', ...events.slice(0, MAX_ROWS).map(item));
  timeline.setAttribute('aria-label', 'Events, oldest first');
  return [
    events.length > 0 ? timeline : none && el('p', 'muted', none),
    capNote(events.length),
    ...incidents
      .slice(0, MAX_ROWS)
      .map((i) =>
        el(
          'p',
          '',
          el('span', 'kind', 'Open incident: '),
          ...join(field('line ', i.line_id), field('', i.reason_code), field('', i.reason_label)),
        ),
      ),
    capNote(incidents.length),
  ];
}

function orderSection(data, order) {
  return el(
    'section',
    '',
    el('h2', '', 'Order ', value(order.order_id)),
    el('p', '', 'State: ', value(order.state), ' · Shop: ', value(order.shop_name)),
    ...entries(data, (r) => r.order_id === order.order_id, order.currency, 'No dated event in this result.'),
  );
}

const MAX_ORDERS = 20;

start('Order timeline', (data) => {
  if (!Array.isArray(data.orders)) return undefined;
  const orders = rowsOf(data.orders);
  // Whatever belongs to no order of this result, such as a return the marketplace lists without an order id.
  const ids = new Set(orders.map((o) => o.order_id).filter(present));
  const unmatched = (r) => !ids.has(r.order_id);
  const other = entries({ ...data, orders: [] }, unmatched, undefined, undefined).filter(Boolean);
  return [
    orders.length === 0 ? el('p', 'muted', 'No order in this result.') : undefined,
    ...orders.slice(0, MAX_ORDERS).map((o) => orderSection(data, o)),
    capNote(orders.length, MAX_ORDERS),
    other.length > 0
      ? el('section', '', heading(2, 'Other (no order of this result named)'), ...other)
      : undefined,
  ];
});
