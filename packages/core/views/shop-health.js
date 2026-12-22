// SPDX-License-Identifier: Apache-2.0
// report_shop_health: one bar per shop for the score (one measure, one colour, its number beside it), then every
// count in a table.

function bars(shops) {
  const max = Math.max(1, ...shops.map((s) => (typeof s.score === 'number' && s.score > 0 ? s.score : 0)));
  return el(
    'ul',
    'bars',
    ...shops.map((s) => {
      const score = typeof s.score === 'number' && s.score > 0 ? s.score : 0;
      const bar = el('div', 'bar');
      bar.style.width = `${(score / max) * 100}%`;
      const plot = el('div', 'plot', bar);
      plot.setAttribute('aria-hidden', 'true');
      const name = el('div', '', value(s.shop_name), ' (', value(s.shop_id), ')');
      const track = el('div', 'track', plot, el('span', 'score', show(s.score)));
      const row = el('li', '', name, track);
      row.title = `Issues: ${show(s.issues)}`;
      return row;
    }),
  );
}

start('Shop health', (data) => {
  const shops = rowsOf(data.items);
  const nodes = [];
  const since = isObject(data.window) ? data.window.importsSince : undefined;
  if (since !== undefined) nodes.push(el('p', 'muted', 'Failed imports counted since ', value(since), '.'));
  if (shops.length === 0) nodes.push(el('p', 'muted', 'No shop to show.'));
  else {
    nodes.push(
      el(
        'section',
        '',
        heading(2, 'Health score by shop (higher needs more attention)'),
        bars(shops.slice(0, MAX_ROWS)),
      ),
      el(
        'section',
        '',
        heading(2, 'Counts'),
        table(
          'Counts by shop',
          [
            { key: 'shop_name', label: 'Shop' },
            { key: 'shop_id', label: 'Id', number: true },
            { key: 'state', label: 'State' },
            { key: 'waiting_acceptance', label: 'Waiting acceptance', number: true },
            { key: 'late_shipping', label: 'Late shipping', number: true },
            { key: 'open_incidents', label: 'Open incidents', number: true },
            { key: 'failed_imports', label: 'Failed imports', number: true },
            { key: 'offers', label: 'Offers', number: true },
            { key: 'score', label: 'Score', number: true },
            { key: 'issues', label: 'Issues' },
            { key: 'who_must_act', label: 'Who must act' },
          ],
          shops,
        ),
      ),
    );
  }
  nodes.push(coverageSection(rowsOf(data.coverage)));
  return nodes;
});
