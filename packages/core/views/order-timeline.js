// SPDX-License-Identifier: Apache-2.0
// get_order: what happened to each seller order, in time order, from the dates the result carries.

/** `2026-01-02 03:04 UTC`, or the text as received when it is not a date. */
function when(iso) {
  const t = typeof iso === 'string' ? Date.parse(iso) : Number.NaN;
  if (Number.isNaN(t)) return undefined;
  return { time: t, label: `${new Date(t).toISOString().slice(0, 16).replace('T', ' ')} UTC`, iso };
}

const words = (...parts) =>
  parts
    .filter((p) => p !== undefined && p !== null && p !== '')
    .map(show)
    .join(' ');

function eventsOf(data, orderId) {
  const events = [];
  const add = (date, kind, text) => {
    if (date !== undefined && date !== null && date !== '') events.push({ at: when(date), date, kind, text });
  };
  const own = (rows) => rowsOf(rows).filter((r) => r.order_id === orderId);
  for (const o of own(data.orders)) {
    add(o.created, 'Order', 'Created');
    add(o.customer_debited, 'Payment', 'Customer debited');
    add(o.shipping_deadline, 'Deadline', 'Shipping deadline');
    add(o.updated, 'Order', 'Last updated');
  }
  for (const l of own(data.lines)) {
    add(l.shipped, 'Line shipped', show(l.line_id));
    add(l.received, 'Line received', show(l.line_id));
  }
  for (const s of own(data.shipments)) {
    add(s.created, 'Shipment created', show(s.shipment_id));
    add(s.shipped, 'Shipment shipped', words(s.shipment_id, s.carrier, s.tracking_number));
  }
  for (const r of own(data.refunds))
    add(r.created, 'Refund', words('Line', r.line_id, 'amount', r.amount, r.state, r.reason_code));
  for (const c of own(data.cancellations))
    add(c.created, 'Cancellation', words('Line', c.line_id, 'amount', c.amount, c.reason_code));
  for (const r of own(data.returns))
    add(r.created, 'Return', words('Return', r.return_id, r.state, r.reason_code));
  // Undated (unreadable) entries go last, in the order they were listed.
  return events.sort((a, b) => (a.at?.time ?? Number.MAX_VALUE) - (b.at?.time ?? Number.MAX_VALUE));
}

function item(event) {
  const time = el('time', 'muted', event.at ? event.at.label : show(event.date));
  if (event.at) time.dateTime = new Date(event.at.time).toISOString();
  return el('li', '', el('div', '', time), el('span', 'kind', `${event.kind}: `), value(event.text));
}

function orderSection(data, order) {
  const events = eventsOf(data, order.order_id);
  const incidents = rowsOf(data.incidents).filter((i) => i.order_id === order.order_id);
  const list = el('ol', 'timeline', ...events.slice(0, MAX_ROWS).map(item));
  list.setAttribute('aria-label', 'Events, oldest first');
  return el(
    'section',
    '',
    el('h2', '', 'Order ', value(order.order_id)),
    el('p', '', 'State: ', value(order.state), ' · Shop: ', value(order.shop_name)),
    events.length > 0 ? list : el('p', 'muted', 'No dated event in this result.'),
    capNote(events.length),
    ...incidents
      .slice(0, MAX_ROWS)
      .map((i) =>
        el(
          'p',
          '',
          el('span', 'kind', 'Open incident: '),
          value(words('line', i.line_id, i.reason_code, i.reason_label)),
        ),
      ),
  );
}

start('Order timeline', (data) => {
  const orders = rowsOf(data.orders);
  if (orders.length === 0) return [el('p', 'muted', 'No order in this result.')];
  return [...orders.slice(0, 20).map((o) => orderSection(data, o)), capNote(orders.length)];
});
