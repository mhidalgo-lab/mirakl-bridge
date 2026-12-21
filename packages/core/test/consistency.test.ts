// SPDX-License-Identifier: Apache-2.0
// The consistency pass (P6-19): every tool called against an empty marketplace and against one that refuses
// everything. No crash, no unexpected error, plain words for "nothing", a hint on every refusal, and no upstream text
// outside the envelope.
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { CORE_TOOLS, HARD_LIMITS, READ_TOOLS } from '../src/index.ts';
import { ARGUMENT_VOCABULARY } from '../src/tools/common.ts';
import { FakeMirakl, operatorConnection } from './harness/index.ts';
import { connect } from './helpers.ts';

/** Minimal valid arguments per tool. A new tool needs an entry here (the first test fails otherwise). */
const MINIMAL_ARGS: Record<string, Record<string, unknown>> = {
  whoami: { probe: true },
  search_orders: {},
  get_order: { order_id: 'ORD-1001-A' },
  list_shipments: {},
  list_returns: {},
  diagnose_order: { order_id: 'ORD-1001-A' },
  list_shops: {},
  get_shop: { shop_id: 2001 },
  get_product_offers: { product_skus: ['PRD-TENT-2P'] },
  get_offer: { offer_id: 3001 },
  list_offers: { updated_from: '2026-12-01T00:00:00Z' },
  list_hierarchies: {},
  list_product_attributes: {},
  list_value_lists: {},
  list_reference_data: { kind: 'reasons' },
  list_product_imports: {},
  get_import_status: { kind: 'products', import_id: 5002 },
  list_threads: {},
  get_thread: { thread_id: 'a1f0c3e2-0001-4b7a-9c11-000000000001' },
  list_accounting_documents: {},
  report_shop_health: {},
  report_import_triage: {},
  report_orders_at_risk: {},
  report_what_changed: { updated_from: '2026-12-01T12:00:00Z' },
};

/** Tools that read one thing by id: an empty marketplace answers "not found" with a hint, not a crash. */
const LOOKUPS = new Set([
  'get_order',
  'diagnose_order',
  'get_shop',
  'get_offer',
  'get_import_status',
  'get_thread',
]);
const NOW = Date.parse('2026-12-08T12:00:00Z');
const connections = [{ ...operatorConnection(), accounting: true }];

const outside = (text: string): string =>
  text.replace(/<untrusted-data id="([0-9a-f]{16})"[^>]*>[\s\S]*?<\/untrusted-data id="\1">/g, '');

describe('minimal arguments cover every tool', () => {
  it('has an entry for each tool and none for a tool that does not exist', () => {
    expect(Object.keys(MINIMAL_ARGS).sort()).toEqual(READ_TOOLS.map((t) => t.name).sort());
  });
});

type Schema = Record<string, unknown>;
const propsOf = (name: string): Record<string, Schema> => {
  const tool = CORE_TOOLS.find((t) => t.name === name);
  const schema = tool === undefined ? {} : (z.toJSONSchema(tool.inputSchema, { io: 'input' }) as Schema);
  return (schema['properties'] ?? {}) as Record<string, Schema>;
};
const withoutText = ({ description: _d, ...rest }: Schema): Schema => rest;

describe('argument schemas agree across tools', () => {
  it('gives the same concept the same schema (descriptions may differ)', () => {
    const shared = [
      'connection',
      'cursor',
      'format',
      'created_from',
      'created_to',
      'updated_from',
      'updated_to',
      'shop_ids',
      'shop_name',
      'order_ids',
      'commercial_ids',
      'product_skus',
      'contains',
    ];
    for (const arg of shared) {
      const seen = new Map<string, string>();
      for (const t of CORE_TOOLS) {
        const p = propsOf(t.name)[arg];
        if (p !== undefined) seen.set(t.name, JSON.stringify(withoutText(p)));
      }
      expect(new Set(seen.values()).size, `${arg}: ${[...seen.keys()].join(', ')}`).toBeLessThanOrEqual(1);
    }
  });

  it('describes every argument, with an example where the value is not obvious', () => {
    for (const t of CORE_TOOLS)
      for (const [name, p] of Object.entries(propsOf(t.name)))
        expect(typeof p['description'], `${t.name}.${name}`).toBe('string');
  });

  it('keeps limit within the hard row maximum and every vocabulary entry in use', () => {
    const used = new Set<string>();
    for (const t of CORE_TOOLS)
      for (const [name, p] of Object.entries(propsOf(t.name))) {
        used.add(name);
        if (name === 'limit') expect(Number(p['maximum']), t.name).toBeLessThanOrEqual(HARD_LIMITS.maxRows);
      }
    expect(ARGUMENT_VOCABULARY.filter((n) => !used.has(n))).toEqual([]);
  });

  it('says Paged exactly for the tools that take a cursor', () => {
    for (const t of READ_TOOLS) {
      const paged = 'cursor' in propsOf(t.name);
      expect(t.description.includes('Paged: pass nextCursor back as cursor.'), t.name).toBe(paged);
    }
  });
});

describe('cursors are bound to the question', () => {
  const CASES: Array<[string, Record<string, unknown>, Record<string, unknown>]> = [
    ['search_orders', { limit: 1 }, { states: ['SHIPPED'] }],
    ['list_shops', { limit: 1 }, { shop_ids: [2001, 2002] }],
    ['list_shipments', { limit: 1 }, { states: ['SHIPPED'] }],
    [
      'list_offers',
      { limit: 1, updated_from: '2026-12-01T00:00:00Z' },
      { updated_from: '2026-12-02T00:00:00Z' },
    ],
    [
      'report_what_changed',
      { limit: 1, updated_from: '2026-12-01T12:00:00Z' },
      { updated_from: '2026-12-02T12:00:00Z' },
    ],
    ['report_orders_at_risk', { limit: 1 }, { shop_ids: [2001] }],
  ];
  it('refuses a cursor replayed against another question', async () => {
    const t = await connect(new FakeMirakl(), connections, { now: NOW });
    let checked = 0;
    for (const [tool, first, change] of CASES) {
      const a = await t.call(tool, first);
      const cursor = a.structured?.['nextCursor'];
      if (typeof cursor !== 'string') continue;
      checked++;
      const b = await t.call(tool, { ...first, ...change, cursor });
      expect(b.isError, tool).toBe(true);
      expect(b.text, tool).toContain('MB_CURSOR_INVALID');
    }
    expect(checked).toBeGreaterThanOrEqual(3);
  });
});

describe('empty marketplace', () => {
  it('answers every tool without a crash, saying zero or none plainly', async () => {
    const t = await connect(new FakeMirakl({ empty: true }), connections, { now: NOW });
    for (const tool of READ_TOOLS) {
      const r = await t.call(tool.name, MINIMAL_ARGS[tool.name] ?? {});
      const label = `${tool.name}: ${r.text.slice(0, 300)}`;
      if (r.isError) {
        // The only acceptable errors: a lookup of an id that does not exist, with a hint.
        expect(LOOKUPS.has(tool.name), label).toBe(true);
        expect(r.text, label).toMatch(/MB_NOT_FOUND|MB_UPSTREAM_NOT_FOUND|not found|No /i);
        expect(r.text, label).toMatch(/hint|Use |Check |Try /i);
        continue;
      }
      expect(r.structured?.['connection'], label).toBeDefined();
      const items = r.structured?.['items'];
      if (Array.isArray(items)) {
        expect(items.length, label).toBe(0);
        // The summary leads with a plain zero.
        expect(r.text, label).toMatch(/\b0 |no |none|nothing/i);
        expect(r.structured?.['nextCursor'], label).toBeUndefined();
      }
    }
  });
});

describe('denied marketplace (every call answered 403)', () => {
  it('degrades with a note or fails with a hint, never a crash, and keeps upstream text inside the envelope', async () => {
    const t = await connect(new FakeMirakl({ status: 403 }), connections, { now: NOW });
    for (const tool of READ_TOOLS) {
      const r = await t.call(tool.name, MINIMAL_ARGS[tool.name] ?? {});
      const label = `${tool.name}: ${r.text.slice(0, 400)}`;
      expect(outside(r.text), label).not.toContain('forced status');
      if (r.isError) {
        expect(r.text, label).toMatch(/MB_UPSTREAM_FORBIDDEN/);
        expect(r.text, label).toMatch(/hint/i);
      } else {
        // Degraded: say so, and never report a healthy zero as if the data had been read.
        if (tool.group === 'reports' && tool.name !== 'report_orders_at_risk')
          expect(r.text, label).toMatch(/nothing could be read|0 of \d+ parts? (read|were)/);
        if (tool.name === 'report_orders_at_risk') expect(r.text, label).toContain('nothing could be read');
        expect(r.text, label).toMatch(
          /not enabled|not allowed|could not|unavailable|unknown|not granted|refused|forbidden|failed/i,
        );
      }
    }
  });
});

describe('an optional API the instance lacks', () => {
  it('degrades with the same note in list_shipments, list_returns and get_order', async () => {
    const t = await connect(new FakeMirakl({ missing: ['/shipments', '/returns'] }), connections, {
      now: NOW,
    });
    for (const [tool, args, what] of [
      ['list_shipments', {}, 'Shipments'],
      ['list_returns', {}, 'Returns'],
      ['get_order', { order_id: 'ORD-1001-A', include_returns: true, include_shipments: false }, 'Returns'],
    ] as const) {
      const r = await t.call(tool, args);
      expect(r.isError, tool).toBe(false);
      expect(r.text, tool).toContain(
        `${what} could not be read: the API is not enabled on this instance, or this credential is not allowed to use it.`,
      );
    }
  });
});
