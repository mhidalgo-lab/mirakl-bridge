// SPDX-License-Identifier: Apache-2.0
// report_shop_health: one bar per shop for the score (one measure, one colour, its number beside it), then every
// count in a table.

function bars(shops, atLeast) {
  const max = Math.max(1, ...shops.map((s) => (typeof s.score === 'number' && s.score > 0 ? s.score : 0)));
  return list(
    'ul',
    'bars',
    ...shops.map((s) => {
      const score = typeof s.score === 'number' && s.score > 0 ? s.score : 0;
      const bar = el('div', 'bar');
      bar.style.width = `${(score / max) * 100}%`;
      const plot = el('div', 'plot', bar);
      plot.setAttribute('aria-hidden', 'true');
      const name = el('div', '', value(s.shop_name), ' (', value(s.shop_id), ')');
      const track = el(
        'div',
        'track',
        plot,
        el(
          'span',
          typeof s.score === 'number' ? 'score count' : 'score',
          atLeast ? 'at least ' : '',
          value(s.score),
        ),
      );
      const row = el('li', '', name, track);
      row.title = `Issues: ${show(s.issues)}`;
      return row;
    }),
  );
}

/** A shop_name that several shops match: the tool used none, so there is no report to draw. */
function candidates(shops) {
  return [
    el(
      'section',
      '',
      heading(2, 'Several shops match; none was used'),
      table(
        'Candidate shops',
        [
          { key: 'shop_id', label: 'Id' },
          { key: 'shop_name', label: 'Shop' },
        ],
        shops,
      ),
    ),
  ];
}

function report(data) {
  if (!Array.isArray(data.items)) return undefined;
  const shops = rowsOf(data.items);
  if (data.ambiguous === true) return candidates(shops);
  if (!Array.isArray(data.coverage)) return undefined;
  const coverage = rowsOf(data.coverage);
  const { gaps, nothing } = readingOf(coverage);
  const nodes = [];
  if (gaps)
    nodes.push(
      incomplete(
        nothing
          ? 'No part of this report could be read: nothing below says how any shop is doing.'
          : 'Scores and counts are lower bounds; see "What was read".',
      ),
    );
  const since = isObject(data.window) ? data.window.importsSince : undefined;
  if (since !== undefined) nodes.push(el('p', 'muted', 'Failed imports counted since ', value(since), '.'));
  if (shops.length === 0)
    nodes.push(el('p', 'muted', gaps ? 'Nothing listed, but not everything was read.' : 'No shop to show.'));
  else {
    nodes.push(
      el(
        'section',
        '',
        heading(2, `Health score by shop${gaps ? ', lower bounds' : ''} (higher needs more attention)`),
        bars(shops.slice(0, MAX_ROWS), gaps),
        capNote(shops.length),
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
            { key: 'score', label: gaps ? 'Score (at least)' : 'Score', number: true },
            { key: 'issues', label: 'Issues' },
            { key: 'who_must_act', label: 'Who must act' },
          ],
          shops,
        ),
      ),
    );
  }
  nodes.push(coverageSection(coverage));
  return nodes;
}

start('Shop health', report, { report: true });
