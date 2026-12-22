// SPDX-License-Identifier: Apache-2.0
// The MCP Apps views (ADR-0033) in a real browser. The page below plays the host: a sandboxed frame, the initialize
// handshake and one tool result. The results come from the real tools against the fake instance with hostile text in
// every field, plus hand-made values no tool would pass on. Nothing may run, load or leave the frame.
import { expect, type Frame, type Page, test } from '@playwright/test';
import { VIEWS } from '../packages/core/src/views/documents.ts';
import { FakeMirakl, operatorConnection } from '../packages/core/test/harness/index.ts';
import { connect } from '../packages/core/test/helpers.ts';

const HOST_URL = 'https://host.example.test/';
const MARKUP =
  '<img src="https://evil.example.test/x" onerror="parent.pwned=1"><script>parent.pwned=2</script>';
const HOSTILE = `${MARKUP} javascript:parent.pwned=3 </script><a href="https://evil.example.test/">go</a>`;

const CALLS: Record<string, Record<string, unknown>> = {
  get_order: { commercial_id: 'ORD-1001' },
  report_shop_health: {},
  report_import_triage: { limit: 5 },
};

test.beforeEach(({ javaScriptEnabled }) => {
  test.skip(javaScriptEnabled === false, 'a view is a script');
});

async function toolResult(
  tool: string,
  args: Record<string, unknown> | undefined = CALLS[tool],
): Promise<{ structuredContent: Record<string, unknown> }> {
  const t = await connect(
    new FakeMirakl({ poison: MARKUP }),
    [{ ...operatorConnection(), customerData: true }],
    {
      now: Date.parse('2026-12-08T12:00:00Z'),
    },
  );
  const r = await t.call(tool, args);
  expect(r.isError, r.text).toBe(false);
  return { structuredContent: r.structured as Record<string, unknown> };
}

interface Opened {
  readonly frame: Frame;
  readonly requests: string[];
  readonly errors: string[];
  /** Messages the view sent to the host. */
  sent(): Promise<Array<{ method?: string; id?: unknown; params?: Record<string, unknown> }>>;
  post(message: unknown): Promise<void>;
}

/** How the host answers `ui/initialize`: it accepts, refuses, or sends a result before answering. */
type Handshake = 'accept' | 'refuse' | 'early';

async function open(
  page: Page,
  tool: string,
  result: unknown,
  theme = 'light',
  handshake: Handshake = 'accept',
): Promise<Opened> {
  const view = VIEWS.find((v) => v.tool === tool);
  const requests: string[] = [];
  const errors: string[] = [];
  page.on('console', (m) => {
    if (m.type() === 'error' || m.type() === 'warning') errors.push(m.text());
  });
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('dialog', (d) => errors.push(d.message()));
  await page.context().route('**/*', (route) => {
    if (route.request().url() === HOST_URL)
      return route.fulfill({ contentType: 'text/html', body: '<!DOCTYPE html><title>host</title><body>' });
    requests.push(route.request().url());
    return route.abort();
  });
  await page.goto(HOST_URL);
  await page.evaluate(
    ({ html, result, theme, handshake }) => {
      const log: unknown[] = [];
      Object.assign(window, { log });
      const frame = document.createElement('iframe');
      frame.id = 'view';
      frame.setAttribute('sandbox', 'allow-scripts');
      frame.style.cssText = 'width:100%;height:700px;border:0';
      const send = (m: object) => frame.contentWindow?.postMessage({ jsonrpc: '2.0', ...m }, '*');
      window.addEventListener('message', (e) => {
        if (e.source !== frame.contentWindow) return;
        log.push(e.data);
        if (e.data.method === 'ui/initialize') {
          if (handshake === 'refuse') {
            send({ id: e.data.id, error: { code: -32600, message: 'no' } });
            return;
          }
          if (handshake === 'early') send({ method: 'ui/notifications/tool-result', params: result });
          send({ id: e.data.id, result: { protocolVersion: '2026-01-26', hostContext: { theme } } });
        }
        if (e.data.method === 'ui/notifications/initialized' && handshake === 'accept')
          send({ method: 'ui/notifications/tool-result', params: result });
      });
      frame.srcdoc = html;
      document.body.style.margin = '0';
      document.body.append(frame);
    },
    { html: view?.html as string, result, theme, handshake },
  );
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { log: unknown[] }).log.length))
    .toBeGreaterThanOrEqual(handshake === 'refuse' ? 1 : handshake === 'early' ? 2 : 3);
  const frame = (await (await page.$('#view'))?.contentFrame()) as Frame;
  return {
    frame,
    requests,
    errors,
    sent: () => page.evaluate(() => (window as unknown as { log: never[] }).log),
    post: (message) =>
      page.evaluate((m) => {
        (document.getElementById('view') as HTMLIFrameElement).contentWindow?.postMessage(m, '*');
      }, message),
  };
}

/** Nothing ran, nothing was fetched, and no element that loads or links exists. */
async function expectInert(page: Page, o: Opened): Promise<void> {
  await expect(o.frame.locator('main :is(img, script, a, iframe, form, link, object, embed)')).toHaveCount(0);
  expect(await page.evaluate(() => (window as unknown as { pwned?: number }).pwned)).toBeUndefined();
  expect(page.url()).toBe(HOST_URL);
  expect(o.requests).toEqual([]);
  expect(o.errors).toEqual([]);
  // Only the handshake and sizes ever go to the host: no tool call, message, link or result data.
  for (const m of await o.sent()) {
    expect(['ui/initialize', 'ui/notifications/initialized', 'ui/notifications/size-changed']).toContain(
      m.method,
    );
    expect(JSON.stringify(m)).not.toContain('ORD-');
  }
}

test('the order timeline draws a get_order result, hostile text as text', async ({ page }) => {
  const o = await open(page, 'get_order', await toolResult('get_order'));
  await expect(o.frame.getByRole('heading', { level: 1, name: 'Order timeline' })).toBeVisible();
  await expect(o.frame.getByRole('heading', { name: 'Order ORD-1001-A' })).toBeVisible();
  const items = o.frame.getByRole('list', { name: 'Events, oldest first' }).first().getByRole('listitem');
  await expect(items.first()).toContainText('2026-11-20 10:00 UTC');
  await expect(items.first()).toContainText('Order: Created');
  await expect(o.frame.locator('main')).toContainText('Shipment shipped: shp-0001 NORTHWIND NW123456789');
  await expect(o.frame.locator('main')).toContainText('<img src=');
  await expectInert(page, o);
});

test('shop health draws bars with their numbers and a table with headers', async ({ page }) => {
  const o = await open(page, 'report_shop_health', await toolResult('report_shop_health'));
  const rows = o.frame.locator('ul.bars li');
  await expect(rows.first()).toBeVisible();
  await expect(rows.first().locator('.score')).toHaveText(/^\d+$/);
  const widths = await o.frame
    .locator('.bar')
    .evaluateAll((bars) => bars.map((b) => b.getBoundingClientRect().width));
  expect(widths[0]).toBeGreaterThan(50);
  expect([...widths].sort((a, b) => b - a)).toEqual(widths);
  await expect(o.frame.getByRole('table', { name: 'Counts by shop' }).getByRole('columnheader')).toHaveCount(
    11,
  );
  await expect(o.frame.getByRole('table', { name: 'Coverage' })).toBeVisible();
  // The table can be reached and scrolled from the keyboard.
  await o.frame.locator('body').click({ position: { x: 1, y: 1 } });
  await page.keyboard.press('Tab');
  await expect(o.frame.getByRole('region', { name: 'Counts by shop' })).toBeFocused();
  await expectInert(page, o);
});

test('import triage draws the grouped errors', async ({ page }) => {
  const o = await open(page, 'report_import_triage', await toolResult('report_import_triage'));
  await expect(o.frame.getByRole('table', { name: 'Error groups' }).getByRole('row').nth(1)).toBeVisible();
  await expect(o.frame.getByRole('table', { name: 'Imports' }).getByRole('row').nth(1)).toBeVisible();
  await expectInert(page, o);
});

for (const view of VIEWS) {
  test(`${view.name}: values no tool would pass on stay text, at 320 pixels and in the dark`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 320, height: 800 });
    const row = new Proxy({}, {}) as Record<string, unknown>;
    for (const key of [
      'order_id',
      'shop_id',
      'shop_name',
      'state',
      'reason',
      'kind',
      'import_id',
      'part',
      'status',
    ])
      row[key] = HOSTILE;
    Object.assign(row, {
      created: HOSTILE,
      score: HOSTILE,
      detail: { toString: 'x' },
      issues: 'x'.repeat(5000),
    });
    const data = {
      orders: [row],
      items: [row],
      groups: [row],
      coverage: [row, null, 7],
      lines: 'not a list',
      window: { since: HOSTILE, importsSince: HOSTILE },
      notes: [HOSTILE],
    };
    const o = await open(page, view.tool, { structuredContent: data }, 'dark');
    await expect(o.frame.locator('main')).toContainText('javascript:parent.pwned=3');
    await expect(o.frame.locator('html')).toHaveAttribute('data-theme', 'dark');
    expect(await o.frame.locator('body').evaluate((b) => getComputedStyle(b).backgroundColor)).toBe(
      'rgb(25, 25, 25)',
    );
    expect(await o.frame.locator('html').evaluate((h) => h.scrollWidth)).toBeLessThanOrEqual(320);
    await o.post({
      jsonrpc: '2.0',
      method: 'ui/notifications/host-context-changed',
      params: { theme: 'light' },
    });
    await expect(o.frame.locator('html')).toHaveAttribute('data-theme', 'light');
    await expectInert(page, o);
  });
}

test('only the embedding window is heard, in the shape of the protocol', async ({ page }) => {
  const o = await open(page, 'report_shop_health', {
    structuredContent: { items: [], coverage: [{ part: 'shops', status: 'read', detail: 'Read in full.' }] },
  });
  const main = o.frame.locator('main');
  await expect(main).toContainText('No shop to show.');
  const forged = { jsonrpc: '2.0', method: 'ui/notifications/tool-cancelled', params: {} };
  // Another frame of the same page is not the host.
  await page.evaluate((m) => {
    const other = document.createElement('iframe');
    other.setAttribute('sandbox', 'allow-scripts');
    other.srcdoc = `<script>parent.frames[0].postMessage(${JSON.stringify(m)}, '*')</script>`;
    document.body.append(other);
    return new Promise((done) => other.addEventListener('load', () => setTimeout(done, 100)));
  }, forged);
  await o.post({ ...forged, jsonrpc: '1.0' });
  await o.post('ui/notifications/tool-cancelled');
  await o.post(null);
  await expect(main).toContainText('No shop to show.');
  // Requests of the host are answered; an unknown one with "method not found".
  await o.post({ jsonrpc: '2.0', id: 7, method: 'ui/resource-teardown', params: {} });
  await o.post({ jsonrpc: '2.0', id: 8, method: 'tools/call', params: { name: 'whoami' } });
  await expect
    .poll(async () => (await o.sent()).filter((m) => m.method === undefined))
    .toEqual([
      { jsonrpc: '2.0', id: 7, result: {} },
      { jsonrpc: '2.0', id: 8, error: { code: -32601, message: 'Method not found' } },
    ]);
  // The same notification from the host is obeyed, and a failed call says so.
  await o.post(forged);
  await expect(main).toContainText('cancelled');
  await o.post({
    jsonrpc: '2.0',
    method: 'ui/notifications/tool-result',
    params: { isError: true, content: [] },
  });
  await expect(main).toContainText('The tool call failed.');
});

test('outside a host a view says so and does nothing', async ({ page }) => {
  await page.setContent(VIEWS[0]?.html as string);
  await expect(page.locator('main')).toContainText('only works inside an MCP client');
});

/** Cell texts of a table's body rows. */
const cells = (frame: Frame, name: string) =>
  frame
    .getByRole('table', { name, exact: true })
    .locator('tbody tr')
    .evaluateAll((rows) => rows.map((r) => [...r.querySelectorAll('th, td')].map((c) => c.textContent)));

const shown = (v: unknown) => (v === undefined || v === null || v === '' ? '—' : String(v));

/** What a table must hold for these rows of a real result. */
const expected = (rows: unknown, keys: readonly string[]) =>
  (rows as Array<Record<string, unknown>>).map((r) => keys.map((k) => shown(r[k])));

const HEALTH = [
  'shop_name',
  'shop_id',
  'state',
  'waiting_acceptance',
  'late_shipping',
  'open_incidents',
  'failed_imports',
  'offers',
  'score',
  'issues',
  'who_must_act',
];
const GROUPS = ['reason', 'kind', 'error_code', 'lines', 'imports', 'category', 'who_must_act', 'next_step'];
const IMPORTS = ['import_id', 'kind', 'shop_id', 'status', 'created', 'lines_in_error', 'error_report'];
const COVERAGE = ['part', 'status', 'detail'];

const READ = { part: 'orders', status: 'read', detail: 'Read in full.' };
const WARNING = 'Incomplete: not everything was read.';

test('every table of a real health report holds the values of the result', async ({ page }) => {
  const result = await toolResult('report_shop_health');
  const data = result.structuredContent;
  const o = await open(page, 'report_shop_health', result);
  expect(await cells(o.frame, 'Counts by shop')).toEqual(expected(data['items'], HEALTH));
  expect(await cells(o.frame, 'Coverage')).toEqual(expected(data['coverage'], COVERAGE));
  const items = data['items'] as Array<Record<string, unknown>>;
  const complete = (data['coverage'] as Array<{ status: string }>).every((c) => c.status === 'read');
  await expect(o.frame.locator('ul.bars li')).toHaveText(
    items.map((s) => `${s['shop_name']} (${s['shop_id']})${complete ? '' : 'at least '}${s['score']}`),
  );
  await expect(o.frame.locator('ul.bars')).toHaveAttribute('role', 'list');
  await expect(o.frame.getByRole('status')).toHaveText('Result shown.');
});

test('every table of a real triage report holds the values of the result', async ({ page }) => {
  const result = await toolResult('report_import_triage');
  const data = result.structuredContent;
  const o = await open(page, 'report_import_triage', result);
  expect(await cells(o.frame, 'Error groups')).toEqual(expected(data['groups'], GROUPS));
  expect(await cells(o.frame, 'Imports')).toEqual(expected(data['items'], IMPORTS));
  expect(await cells(o.frame, 'Coverage')).toEqual(expected(data['coverage'], COVERAGE));
});

test('a timeline draws every kind of entry, one isolate per field, and what names no order', async ({
  page,
}) => {
  const data = {
    orders: [{ order_id: 'A', state: 'SHIPPED', shop_name: 'Lumen', currency: 'EUR' }],
    lines: [{ order_id: 'A', line_id: 'A-1', received: '2026-01-05T00:00:00Z' }],
    shipments: [{ order_id: 'A', shipment_id: 'S1', carrier: 'NORTHWIND' }],
    refunds: [
      {
        order_id: 'A',
        line_id: 'A-1',
        amount: 10,
        shipping_amount: 2,
        state: 'REFUNDED',
        reason_code: 'R1',
        created: '2026-01-02T00:00:00Z',
      },
    ],
    cancellations: [
      { order_id: 'A', line_id: 'A-1', amount: 3, reason_code: 'C1', created: '2026-01-03T00:00:00Z' },
    ],
    returns: [
      {
        order_id: 'A',
        return_id: 'RT1',
        state: 'OPENED',
        reason_code: 'B1',
        created: '2026-01-04T00:00:00Z',
      },
      { return_id: 'RT2', state: 'CLOSED', reason_code: 'B2', created: '2026-01-06T00:00:00Z' },
      { return_id: 'RT3', state: 'OPENED' },
    ],
    incidents: [{ order_id: 'A', line_id: 'A-1', reason_code: 'I1', reason_label: 'Damaged' }],
  };
  const o = await open(page, 'get_order', { structuredContent: data });
  const own = o.frame.locator('section').filter({ has: o.frame.getByRole('heading', { name: 'Order A' }) });
  await expect(own.getByRole('listitem')).toHaveText([
    '2026-01-02 00:00 UTCRefund: Line A-1 amount 10 EUR shipping amount 2 EUR REFUNDED R1',
    '2026-01-03 00:00 UTCCancellation: Line A-1 amount 3 EUR C1',
    '2026-01-04 00:00 UTCReturn: Return RT1 OPENED B1',
    '2026-01-05 00:00 UTCLine received: A-1',
    '—Shipment created: S1',
  ]);
  await expect(own.getByRole('listitem').first().locator('.value')).toHaveText([
    'A-1',
    '10',
    'EUR',
    '2',
    'EUR',
    'REFUNDED',
    'R1',
  ]);
  await expect(own).toContainText('Open incident: line A-1 I1 Damaged');
  const other = o.frame.locator('section').filter({ has: o.frame.getByRole('heading', { name: /^Other/ }) });
  await expect(other.getByRole('listitem')).toHaveText([
    '2026-01-06 00:00 UTCReturn: Return RT2 CLOSED B2',
    '—Return: Return RT3 OPENED',
  ]);
  await expect(o.frame.locator('ol').first()).toHaveAttribute('role', 'list');
});

test('every cap of the timeline is said', async ({ page }) => {
  const orders = Array.from({ length: 25 }, (_, i) => ({ order_id: `O${i}` }));
  const many = (n: number) => Array.from({ length: n }, () => ({ order_id: 'O0', created: '2026-01-02' }));
  const o = await open(page, 'get_order', {
    structuredContent: { orders, refunds: many(205), incidents: many(201) },
  });
  await expect(o.frame.getByRole('heading', { level: 2 })).toHaveCount(20);
  const main = o.frame.locator('main');
  await expect(main).toContainText('First 20 of 25 rows shown.');
  await expect(main).toContainText('First 200 of 205 rows shown.');
  await expect(main).toContainText('First 200 of 201 rows shown.');
  await expect(o.frame.getByRole('listitem')).toHaveCount(200);
  await expect(o.frame.getByText('Open incident:')).toHaveCount(200);
});

test('every cap of the report tables and bars is said', async ({ page }) => {
  const rows = Array.from({ length: 203 }, (_, i) => ({
    shop_id: i,
    reason: `r${i}`,
    import_id: i,
    score: 1,
  }));
  const o = await open(page, 'report_shop_health', { structuredContent: { items: rows, coverage: [READ] } });
  await expect(o.frame.locator('ul.bars li')).toHaveCount(200);
  expect(await cells(o.frame, 'Counts by shop')).toHaveLength(200);
  await expect(o.frame.getByText('First 200 of 203 rows shown.')).toHaveCount(2);
  await o.post({
    jsonrpc: '2.0',
    method: 'ui/notifications/tool-result',
    params: { structuredContent: { ambiguous: true, items: rows } },
  });
  await expect(o.frame.getByText('First 200 of 203 rows shown.')).toHaveCount(1);
  const t = await open(page, 'report_import_triage', {
    structuredContent: { groups: rows, items: rows, coverage: [READ] },
  });
  expect(await cells(t.frame, 'Error groups')).toHaveLength(200);
  expect(await cells(t.frame, 'Imports')).toHaveLength(200);
  await expect(t.frame.getByText('First 200 of 203 rows shown.')).toHaveCount(2);
});

test('an ambiguous shop name is drawn as candidates, not as a report', async ({ page }) => {
  const result = await toolResult('report_shop_health', { shop_name: 'en' });
  expect(result.structuredContent['ambiguous']).toBe(true);
  const o = await open(page, 'report_shop_health', result);
  await expect(o.frame.getByRole('heading', { name: 'Several shops match; none was used' })).toBeVisible();
  expect(await cells(o.frame, 'Candidate shops')).toEqual(
    expected(result.structuredContent['items'], ['shop_id', 'shop_name']),
  );
  await expect(o.frame.locator('.bar')).toHaveCount(0);
  await expect(o.frame.getByRole('table')).toHaveCount(1);
});

for (const status of ['partial', 'not granted', 'unavailable', 'skipped (budget)']) {
  test(`a report with a part ${status} says it is incomplete`, async ({ page }) => {
    const coverage = [READ, { part: 'imports', status, detail: 'd' }];
    const o = await open(page, 'report_shop_health', {
      structuredContent: { items: [{ shop_id: 1, shop_name: 'Lumen', score: 4 }], coverage },
    });
    const main = o.frame.locator('main');
    await expect(main).toContainText(`${WARNING} Scores and counts are lower bounds`);
    await expect(o.frame.locator('ul.bars .score')).toHaveText('at least 4');
    await expect(o.frame.getByRole('columnheader', { name: 'Score (at least)' })).toBeVisible();
    await expect(o.frame.getByRole('heading', { name: /lower bounds/ })).toBeVisible();
    const t = await open(page, 'report_import_triage', {
      structuredContent: { groups: [], items: [], coverage },
    });
    await expect(t.frame.locator('main')).toContainText(`${WARNING} Counts are lower bounds`);
    await expect(t.frame.getByText('Nothing listed, but not everything was read.')).toHaveCount(2);
    await expect(t.frame.locator('main')).not.toContainText(/No (error|failed|shop)/);
  });
}

test('a report that read nothing never says there is nothing', async ({ page }) => {
  const coverage = [{ part: 'shops', status: 'unavailable', detail: 'd' }];
  const o = await open(page, 'report_shop_health', { structuredContent: { items: [], coverage } });
  await expect(o.frame.locator('main')).toContainText('No part of this report could be read');
  await expect(o.frame.locator('main')).not.toContainText('No shop to show');
  const t = await open(page, 'report_import_triage', {
    structuredContent: { groups: [], items: [], coverage },
  });
  await expect(t.frame.locator('main')).toContainText('No part of this report could be read');
  await expect(t.frame.locator('main')).not.toContainText(/No (error|failed)/);
});

test('a report cancelled, failed or running as a task is not drawn as complete', async ({ page }) => {
  for (const tool of ['report_shop_health', 'report_import_triage']) {
    const o = await open(page, tool, { structuredContent: {} });
    const status = o.frame.getByRole('status');
    const main = o.frame.locator('main');
    const post = (method: string, params: unknown) => o.post({ jsonrpc: '2.0', method, params });
    await expect(status).toHaveText('This result has nothing to draw. Read the text answer.');
    await post('ui/notifications/tool-result', { resultType: 'task', taskId: 't1', status: 'working' });
    await expect(status).toContainText('running as a task');
    await post('ui/notifications/tool-result', { taskId: 't1', status: 'cancelled' });
    await expect(main).toContainText(WARNING);
    await post('ui/notifications/tool-result', { isError: true, content: [] });
    await expect(status).toHaveText('The tool call failed. Read the text answer.');
    await expect(main).toContainText(WARNING);
    await post('ui/notifications/tool-cancelled', {});
    await expect(status).toHaveText('The tool call was cancelled.');
    await expect(main).toContainText(`${WARNING} The report stopped before it finished`);
    await expect(o.frame.getByRole('table')).toHaveCount(0);
  }
});

test('a refused handshake is said', async ({ page }) => {
  const o = await open(page, 'get_order', {}, 'light', 'refuse');
  await expect(o.frame.getByRole('status')).toContainText('refused to start this view');
});

test('a result sent before the handshake ends is ignored', async ({ page }) => {
  const result = { structuredContent: { orders: [{ order_id: 'A' }] } };
  const o = await open(page, 'get_order', result, 'light', 'early');
  await expect.poll(async () => (await o.sent()).length).toBeGreaterThanOrEqual(2);
  await expect(o.frame.getByRole('status')).toHaveText('Waiting for the result…');
  await expect(o.frame.getByRole('heading', { name: 'Order A' })).toHaveCount(0);
  await o.post({ jsonrpc: '2.0', method: 'ui/notifications/tool-result', params: result });
  await expect(o.frame.getByRole('heading', { name: 'Order A' })).toBeVisible();
});

test('back-office links of a result are not drawn and never become a link', async ({ page }) => {
  const result = await toolResult('get_order');
  const plain = await open(page, 'get_order', result);
  const before = await plain.frame.locator('main').innerHTML();
  const url = 'https://backoffice.example.test/orders/ORD-1001-A';
  const linked = await open(page, 'get_order', {
    structuredContent: {
      ...result.structuredContent,
      backofficeLinks: [{ id: 'ORD-1001-A', url }],
    },
  });
  expect(await linked.frame.locator('main').innerHTML()).toBe(before);
  await expect(linked.frame.locator('a')).toHaveCount(0);
  await expectInert(page, linked);
});
