// SPDX-License-Identifier: Apache-2.0
// Answers of the read tools that used to mislead or to say nothing: a paid order that may not be, dates that do not
// exist, a SKU given twice, an unknown hierarchy, rejected lines without a report, a refused document type.
import { describe, expect, it } from 'vitest';
import { CORE_TOOLS, checkOrder, type FetchLike } from '../src/index.ts';
import { FakeMirakl, operatorConnection } from './harness/index.ts';
import { ORDERS } from './harness/marketplace.ts';
import { connect } from './helpers.ts';

/** The fake, with one path answered by `answer`. */
const answering = (fake: FakeMirakl, path: string, answer: () => Response): FetchLike =>
  (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    return url.pathname.endsWith(path) ? answer() : fake.fetch(input as string, init);
  }) as FetchLike;

const DATE_ARGS = CORE_TOOLS.flatMap((tool) =>
  Object.keys((tool.inputSchema as unknown as { shape: Record<string, unknown> }).shape)
    .filter((n) => /^(created|updated)_(from|to)$/.test(n))
    .map((n) => [tool.name, n] as const),
);

describe('diagnose_order', () => {
  const order = ORDERS.find((o) => o['order_id'] === 'ORD-1002-A') as Record<string, unknown>;
  const at = (hoursLeft: number) =>
    checkOrder(order, [], Date.parse(String(order['shipping_deadline'])) - hoursLeft * 3_600_000).find(
      (c) => c.check === 'shipping deadline',
    )?.status;

  it('wants attention for a deadline within 24 hours', () => {
    expect(at(10)).toBe('attention');
    expect(at(24)).toBe('attention');
    expect(at(25)).toBe('pass');
    expect(at(-1)).toBe('fail');
  });

  it('does not call an order in SHIPPING paid', () => {
    const state = checkOrder(order, [], 0).find((c) => c.check === 'state')?.detail;
    expect(state).toContain('SHIPPING');
    expect(state).not.toMatch(/paid/i);
  });
});

describe('dates that do not exist', () => {
  it.each(DATE_ARGS)('%s refuses them in %s before any request', async (tool, argument) => {
    const t = await connect(new FakeMirakl(), [{ ...operatorConnection(), accounting: true }]);
    for (const value of ['2026-13-01', '2026-02-30', '2026-01-31T25:00:00Z']) {
      const base =
        argument === 'updated_to' && tool === 'report_what_changed' ? { updated_from: '2026-01-01' } : {};
      const r = await t.call(tool, { ...base, [argument]: value });
      expect(r.isError, value).toBe(true);
      expect(r.text).toContain('not a valid date');
    }
    expect(t.fake.requests).toEqual([]);
  });

  it('takes a leap day and an offset without a colon', async () => {
    const t = await connect();
    for (const value of ['2024-02-29', '2026-01-31T10:00:00+0200', '2026-01-31T10:00']) {
      const r = await t.call('search_orders', { created_from: value });
      expect(r.isError, `${value}: ${r.text}`).toBe(false);
    }
  });
});

describe('clearer answers', () => {
  it('counts a SKU given twice once', async () => {
    const t = await connect();
    const r = await t.call('get_product_offers', { product_skus: ['PRD-LAMP-01', 'PRD-LAMP-01'] });
    expect(r.text).toContain('for 1 of 1 product(s)');
    const twice = await t.call('get_product_offers', { product_skus: ['PRD-NONE', 'PRD-NONE'] });
    expect(twice.text).toContain('1 SKU(s) were not returned');
  });

  it.each([
    ['list_hierarchies', '/hierarchies', 'hierarchies'],
    ['list_product_attributes', '/products/attributes', 'attributes'],
  ])('%s says that a hierarchy code gave nothing', async (tool, path, key) => {
    const fake = new FakeMirakl();
    const t = await connect(fake, undefined, {
      fetch: answering(fake, path, () => Response.json({ [key]: [] })),
    });
    expect((await t.call(tool, { hierarchy: 'NOPE' })).text).toContain('nothing for this hierarchy code');
    expect((await t.call(tool, {})).text).not.toContain('nothing for this hierarchy code');
  });

  // The redactor takes the word after "credential:" for a secret: the message must reach the reader whole.
  it.each([
    ['list_product_imports', {}],
    ['report_import_triage', {}],
    ['get_import_status', { import_id: 'pri-7002' }],
  ])('%s asks an operator for the shop of price imports in full', async (tool, args) => {
    const t = await connect();
    const r = await t.call(tool, { kind: 'prices', ...args });
    expect(r.text).toContain('Mirakl lists price imports for one shop at a time');
    expect(r.text).not.toContain('REDACTED');
    expect(t.fake.requests).toEqual([]);
  });

  it('get_import_status says that rejected lines have no report', async () => {
    const fake = new FakeMirakl();
    const status = (lines_in_error: number) => () =>
      Response.json({
        import_id: 6001,
        shop_id: 2001,
        status: 'COMPLETE',
        has_error_report: false,
        lines_in_error,
      });
    const ask = async (lines: number) =>
      (
        await connect(fake, undefined, { fetch: answering(fake, '/offers/imports/6001', status(lines)) })
      ).call('get_import_status', { kind: 'offers', import_id: 6001 });
    expect((await ask(2)).text).toContain(
      'counts 2 line(s) in error but says this import has no error report',
    );
    expect((await ask(0)).text).not.toContain('no error report');
  });

  it('list_accounting_documents says that an instance may not offer AUTO_INVOICE_V2', async () => {
    const fake = new FakeMirakl();
    const t = await connect(fake, [{ ...operatorConnection(), accounting: true }], {
      fetch: answering(fake, '/invoices', () => Response.json({ message: 'refused' }, { status: 400 })),
    });
    const v2 = await t.call('list_accounting_documents', { kind: 'AUTO_INVOICE_V2' });
    expect(v2.text).toMatch(/^MB_UPSTREAM_REJECTED/);
    expect(v2.text).toContain('may not offer AUTO_INVOICE_V2');
    const other = await t.call('list_accounting_documents', { kind: 'MANUAL_CREDIT' });
    expect(other.text).not.toContain('AUTO_INVOICE_V2');
  });
});
