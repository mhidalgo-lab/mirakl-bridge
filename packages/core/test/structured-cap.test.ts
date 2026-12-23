// SPDX-License-Identifier: Apache-2.0
// ADR-0037: `structuredContent` holds the same rows as the text. Every tool is run with one row of output allowed: no
// list may hold more, and a list that was cut says so.
import { describe, expect, it } from 'vitest';
import { FakeMirakl, operatorConnection, sellerConnection } from './harness/index.ts';
import { connect } from './helpers.ts';
import { CALLS } from './hostile-fixtures.ts';

/** Fields that are not rows of a block: our own lists, which the text does not cap. */
const OWN = new Set(['tools', 'compositeGaps', 'hiddenByBudget', 'notes']);

describe('structuredContent is capped like the text', () => {
  for (const [tool, args, now] of CALLS) {
    it(`${tool} ${JSON.stringify(args)}`, async () => {
      const t = await connect(new FakeMirakl(), undefined, {
        limits: { maxOutputRows: 1 },
        ...(now === undefined ? {} : { now }),
      });
      const r = await t.call(tool, args);
      expect(r.isError, r.text).toBe(false);
      const truncated = (r.structured?.['truncated'] ?? {}) as Record<
        string,
        { shown: number; total: number }
      >;
      for (const [key, value] of Object.entries(r.structured ?? {})) {
        if (OWN.has(key) || !Array.isArray(value)) continue;
        expect(value.length, key).toBeLessThanOrEqual(1);
      }
      for (const [key, cut] of Object.entries(truncated)) {
        expect(r.structured?.[key], key).toHaveLength(cut.shown);
        expect(cut.total, key).toBeGreaterThan(cut.shown);
      }
    });
  }
});

const RECENT = new Date(Date.parse('2026-12-08T12:00:00Z') - 3 * 86_400_000).toISOString();

/** Every tool that pages, with arguments that list something. */
const PAGED: readonly (readonly [tool: string, args: Record<string, unknown>])[] = [
  ['search_orders', { limit: 3 }],
  ['list_shops', { limit: 3 }],
  ['list_accounting_documents', { limit: 3 }],
  ['list_offers', { connection: 'seller', limit: 2 }],
  ['list_offers', { updated_from: RECENT, limit: 3 }],
  ['list_shipments', { limit: 3 }],
  ['list_returns', {}],
  ['list_threads', {}],
  ['list_threads', { needs_reply: true }],
  ['list_product_imports', { kind: 'offers' }],
  ['list_product_imports', { kind: 'prices' }],
  ['report_orders_at_risk', { limit: 3 }],
  ['report_what_changed', { updated_from: RECENT, limit: 4 }],
];

describe('a page that cannot be shown whole', () => {
  for (const [tool, args] of PAGED) {
    it(`${tool} ${JSON.stringify(args)}: the cursor goes on after the last row shown`, async () => {
      const all = async (maxOutputRows: number) => {
        const t = await connect(
          new FakeMirakl(),
          [{ ...operatorConnection(), accounting: true }, sellerConnection()],
          {
            now: Date.parse('2026-12-08T12:00:00Z'),
            limits: { maxOutputRows },
          },
        );
        const rows: unknown[] = [];
        let cursor: unknown;
        let calls = 0;
        do {
          const r = await t.call(tool, cursor === undefined ? args : { ...args, cursor });
          expect(r.isError, r.text).toBe(false);
          // The summary counts and ranges the rows shown, not the rows read.
          if (maxOutputRows === 1) {
            const summary = r.text.split('\n')[0] as string;
            // "N distinct order(s)" counts the data of a report, not rows shown.
            expect(Number(/^(\d+) (?!distinct)/.exec(summary)?.[1] ?? 0), summary).toBeLessThanOrEqual(1);
            const range = /rows (\d+)-(\d+)/.exec(summary);
            if (range !== null) expect(range[2], summary).toBe(range[1]);
            expect(r.text).not.toMatch(/Showing (?:[2-9]|\d\d)/);
          }
          rows.push(...((r.structured?.['items'] ?? []) as unknown[]));
          cursor = r.structured?.['nextCursor'];
        } while (cursor !== undefined && ++calls < 100);
        return rows;
      };
      const whole = await all(100);
      expect(whole.length).toBeGreaterThan(1);
      expect(await all(1)).toEqual(whole);
    });
  }
});

it('counts the shops shown in the shop health summary, not the shops ranked', async () => {
  const t = await connect(new FakeMirakl(), undefined, { limits: { maxOutputRows: 1 } });
  const r = await t.call('report_shop_health');
  expect(r.structured?.['truncated']).toMatchObject({ items: { shown: 1 } });
  expect(r.text.split('\n')[0]).toContain(' 1 shop(s) shown of ');
});
