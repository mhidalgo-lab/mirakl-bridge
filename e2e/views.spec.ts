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

async function toolResult(tool: string): Promise<{ structuredContent: Record<string, unknown> }> {
  const t = await connect(
    new FakeMirakl({ poison: MARKUP }),
    [{ ...operatorConnection(), customerData: true }],
    {
      now: Date.parse('2026-12-08T12:00:00Z'),
    },
  );
  const r = await t.call(tool, CALLS[tool]);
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

async function open(page: Page, tool: string, result: unknown, theme = 'light'): Promise<Opened> {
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
    ({ html, result, theme }) => {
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
        if (e.data.method === 'ui/initialize')
          send({ id: e.data.id, result: { protocolVersion: '2026-01-26', hostContext: { theme } } });
        if (e.data.method === 'ui/notifications/initialized')
          send({ method: 'ui/notifications/tool-result', params: result });
      });
      frame.srcdoc = html;
      document.body.style.margin = '0';
      document.body.append(frame);
    },
    { html: view?.html as string, result, theme },
  );
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { log: unknown[] }).log.length))
    .toBeGreaterThanOrEqual(3);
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
  const o = await open(page, 'report_shop_health', { structuredContent: { items: [] } });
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
