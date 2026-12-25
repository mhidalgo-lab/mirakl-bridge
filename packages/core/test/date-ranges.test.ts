// SPDX-License-Identifier: Apache-2.0
// A date range that ends before it starts is refused before any request, by every tool that takes a range (P9-14).
import { describe, expect, it } from 'vitest';
import { CORE_TOOLS } from '../src/index.ts';
import { FakeMirakl, operatorConnection } from './harness/index.ts';
import { connect } from './helpers.ts';

/** Every `<field>_from` / `<field>_to` pair of every tool, found in the input schemas: a new one is covered. */
const RANGES = CORE_TOOLS.flatMap((tool) => {
  const names = Object.keys((tool.inputSchema as unknown as { shape: Record<string, unknown> }).shape);
  return names
    .filter((n) => n.endsWith('_to') && names.includes(n.replace(/_to$/, '_from')))
    .map((to) => [tool.name, to.replace(/_to$/, '_from'), to] as const);
});

const day = (offset: number): string => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

describe('date ranges', () => {
  it('knows the tools that take one', () => {
    expect([...new Set(RANGES.map(([tool]) => tool))].sort()).toEqual([
      'list_accounting_documents',
      'list_returns',
      'list_shipments',
      'report_what_changed',
      'search_orders',
    ]);
  });

  it.each(RANGES)('%s refuses %s after %s before any request', async (tool, from, to) => {
    const t = await connect(new FakeMirakl(), [{ ...operatorConnection(), accounting: true }]);
    const r = await t.call(tool, { [from]: day(-1), [to]: day(-3) });
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/^MB_INPUT_INVALID/);
    expect(r.text).toContain(from);
    expect(r.text).toContain(to);
    expect(t.fake.requests).toEqual([]);
  });

  it.each(RANGES.filter(([tool]) => tool !== 'report_what_changed'))(
    '%s takes %s and %s inside one day',
    async (tool, from, to) => {
      const t = await connect(new FakeMirakl(), [{ ...operatorConnection(), accounting: true }]);
      const r = await t.call(tool, { [from]: `${day(-1)}T12:00:00Z`, [to]: day(-1) });
      expect(r.text).not.toMatch(/ends before it starts/);
      expect(t.fake.requests.length).toBeGreaterThan(0);
    },
  );

  it.each(RANGES.filter(([tool]) => tool !== 'report_what_changed'))(
    '%s sends %s and a date alone in %s as the end of that day',
    async (tool, from, to) => {
      const t = await connect(new FakeMirakl(), [{ ...operatorConnection(), accounting: true }]);
      await t.call(tool, { [from]: day(-1), [to]: day(-1) });
      const sent = [...(t.fake.apiRequests.at(-1)?.query.values() ?? [])];
      expect(sent).toContain(day(-1));
      expect(sent).toContain(`${day(-1)}T23:59:59Z`);
    },
  );

  it('search_orders finds the orders of a single day', async () => {
    const t = await connect(new FakeMirakl());
    const all = await t.call('search_orders', { limit: 100 });
    const created = ((all.structured?.['items'] ?? []) as Array<{ created: string }>)[0]?.created.slice(
      0,
      10,
    );
    expect(created).toBeTypeOf('string');
    const r = await t.call('search_orders', { created_from: created, created_to: created });
    expect(r.structured?.['totalCount']).toBeGreaterThan(0);
  });
});
