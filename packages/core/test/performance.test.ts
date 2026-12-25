// SPDX-License-Identifier: Apache-2.0
// P9-03: every composite at its worst (full pages, further pages, every optional part, a 429 on every URL), and the
// shortened request chains: same answers and same requests as one by one, also when a request fails.
import { describe, expect, it } from 'vitest';
import { READ_TOOLS } from '../src/index.ts';
import { updateOffers } from '../src/tools/writes/update-offers.ts';
import {
  oauthConnection,
  operatorConnection,
  sellerConnection,
  testContext,
  WorstCaseMirakl,
  type WorstCaseOptions,
  worstShopName,
} from './harness/index.ts';
import { connect } from './helpers.ts';

const NOW = Date.parse('2026-12-20T12:00:00Z');
const BUDGET = 20;
const recent = new Date(NOW - 3 * 86_400_000).toISOString();

interface Scenario {
  readonly name: string;
  readonly tool: string;
  readonly args: Record<string, unknown>;
  /** Requests without retries, at worst. */
  readonly requests: number;
  /** Longest chain one by one, and with independent reads side by side. */
  readonly depth: readonly [before: number, after: number];
  /** Text of the answer that says something was cut short. */
  readonly says: readonly RegExp[];
  /** Rows of `structured.items` when it is not held to 100 (only the text block is capped there). */
  readonly items?: number;
}

const SCENARIOS: readonly Scenario[] = [
  {
    name: 'shop health by a name on the second page of shops',
    tool: 'report_shop_health',
    args: { shop_name: worstShopName(150) },
    requests: 8,
    depth: [8, 5],
    says: [/100 of 500 orders read|counts are lower bounds|lower bounds/, /first page of offer imports/],
  },
  {
    name: 'shop health ranking',
    tool: 'report_shop_health',
    args: { limit: 20 },
    requests: 6,
    depth: [6, 3],
    says: [
      /100 of 500 shops read/,
      /100 of 500 orders read/,
      /first page of offer imports/,
      /20 shop\(s\) shown of/,
    ],
  },
  {
    name: 'orders at risk',
    tool: 'report_orders_at_risk',
    args: { limit: 100 },
    requests: 5,
    depth: [5, 3],
    says: [
      /At least /,
      /Read the oldest 100 and the newest 100 of 500 order\(s\)/,
      /more rows on the next page/,
    ],
  },
  {
    name: 'import triage',
    tool: 'report_import_triage',
    args: { limit: 5 },
    requests: 7,
    depth: [7, 4],
    says: [
      /5 of 200 error reports read/,
      /first page of offers imports/,
      /5 cut at its first 500 lines, so line counts are lower bounds/,
      /100 of 200 failed imports rows shown/,
    ],
    items: 200,
  },
  {
    name: 'what changed',
    tool: 'report_what_changed',
    args: { updated_from: recent, limit: 100 },
    requests: 6,
    depth: [6, 3],
    says: [
      /of 500 order\(s\)/,
      /Read 100 shop\(s\) of 500/,
      /first 100 are listed/,
      /more exist/,
      /more rows on the next page/,
    ],
  },
  {
    name: 'diagnose a purchase',
    tool: 'diagnose_order',
    args: { commercial_id: 'ORD-5000' },
    requests: 2,
    depth: [2, 2],
    says: [/first 100 shipments/],
  },
  {
    name: 'get order with every optional read',
    tool: 'get_order',
    args: { order_id: 'ORD-1001-A', include_documents: true, include_returns: true },
    requests: 5,
    depth: [5, 5],
    says: [/More shipments exist/],
  },
];

/** The answer without what differs from call to call. */
const stable = (r: { text: string; structured: unknown; isError: boolean }) => ({
  isError: r.isError,
  text: r.text.replace(/ id="[0-9a-f]+"/g, ''),
  structured: r.structured,
});

async function run(
  s: Pick<Scenario, 'tool' | 'args'>,
  options: Partial<WorstCaseOptions> & { concurrency?: number; budget?: number; oauth?: boolean } = {},
) {
  const { concurrency = 3, budget = BUDGET, oauth = false, ...fake } = options;
  const upstream = new WorstCaseMirakl({ now: NOW, latencyMs: 5, ...fake });
  const c = await connect(
    upstream.fake,
    [oauth ? oauthConnection('default') : operatorConnection(), sellerConnection()],
    { now: NOW, limits: { callBudget: budget }, concurrency, fetch: upstream.fetch },
  );
  const result = await c.call(s.tool, s.args);
  return { result, upstream, used: c.contexts.at(-1)?.budget.used ?? 0 };
}

const cost = (tool: string): number => READ_TOOLS.find((t) => t.name === tool)?.cost ?? 0;
const urls = (u: WorstCaseMirakl) => u.spans.map((s) => s.url).sort();

describe.each(SCENARIOS)('worst case: $name', (s) => {
  it('stays within the declared cost and the output caps, says what was cut, and has a shorter chain', async () => {
    const before = await run(s, { concurrency: 1 });
    const after = await run(s);
    expect(after.result.isError).toBe(false);
    expect(after.upstream.distinct).toBe(s.requests);
    expect(after.upstream.spans.length).toBe(s.requests);
    expect(s.requests).toBeLessThanOrEqual(cost(s.tool));
    expect([before.upstream.depth, after.upstream.depth]).toEqual(s.depth);
    for (const pattern of s.says) expect(after.result.text).toMatch(pattern);
    expect(rowsOf(after.result.structured)).toBeLessThanOrEqual(s.items ?? 100);
    expect(stable(after.result)).toEqual(stable(before.result));
    expect(urls(after.upstream)).toEqual(urls(before.upstream));
  });

  it('with a 429 on every URL retries within the budget and gives the same answer', async () => {
    const clean = await run(s);
    const limited = await run(s, { rateLimit: true });
    expect(limited.upstream.distinct).toBe(s.requests);
    expect(limited.upstream.spans.length).toBe(2 * s.requests);
    expect(limited.used).toBe(2 * s.requests);
    expect(limited.used).toBeLessThanOrEqual(BUDGET);
    // The summary counts attempts; everything else is the clean answer.
    const counted = (r: Awaited<ReturnType<typeof run>>['result']) =>
      JSON.stringify(stable(r)).replace(/\d+ Mirakl requests/g, 'n Mirakl requests');
    expect(counted(limited.result)).toBe(counted(clean.result));
  });

  it('with a budget of its declared cost and a 429 on every URL, behaves as one by one', async () => {
    const options = { rateLimit: true, budget: cost(s.tool) };
    const before = await run(s, { ...options, concurrency: 1 });
    const after = await run(s, options);
    expect(after.used).toBeLessThanOrEqual(cost(s.tool));
    expect(stable(after.result)).toEqual(stable(before.result));
    expect(urls(after.upstream)).toEqual(urls(before.upstream));
  });
});

const rowsOf = (structured: Record<string, unknown> | undefined): number =>
  (structured?.['items'] as unknown[] | undefined)?.length ?? 0;

/** Each endpoint of the composites, to fail one at a time. */
const ENDPOINTS: ReadonlyArray<readonly [Scenario['name'], RegExp]> = [
  ['shop health ranking', /^\/shops$/],
  ['shop health ranking', /^\/orders$/],
  ['shop health ranking', /^\/products\/imports$/],
  ['orders at risk', /^\/orders$/],
  ['import triage', /^\/products\/imports$/],
  ['import triage', /^\/offers\/imports$/],
  ['import triage', /^\/offers\/imports\/\d+\/error_report$/],
  ['what changed', /^\/orders$/],
  ['what changed', /^\/offers\/export$/],
  ['what changed', /^\/shops$/],
  ['what changed', /^\/inbox\/threads$/],
];

describe('a failing request behaves as one by one', () => {
  for (const status of [403, 404, 503])
    it.each(ENDPOINTS)(`${status} on %s %s`, async (name, path) => {
      const s = SCENARIOS.find((x) => x.name === name) as Scenario;
      const before = await run(s, { fail: { path, status }, concurrency: 1 });
      const after = await run(s, { fail: { path, status } });
      expect(stable(after.result)).toEqual(stable(before.result));
      expect(urls(after.upstream)).toEqual(urls(before.upstream));
      expect(after.used).toBe(before.used);
    });

  it('a refused credential costs one request, not one per part', async () => {
    for (const s of SCENARIOS.slice(1, 5)) {
      const after = await run(s, { fail: { path: /./, status: 401 } });
      const before = await run(s, { fail: { path: /./, status: 401 }, concurrency: 1 });
      expect(after.result.isError).toBe(true);
      expect(after.upstream.spans.length).toBe(before.upstream.spans.length);
    }
  });

  it('a shop id that does not exist ends the call after the shop list', async () => {
    const upstream = await run({ tool: 'report_shop_health', args: { shop_id: 999_999 } }, {});
    expect(upstream.result.isError).toBe(true);
    expect(upstream.upstream.spans.length).toBe(1);
  });

  it('an unreachable instance costs what it did one by one', async () => {
    for (const s of SCENARIOS.slice(1, 5)) {
      const after = await run(s, { fail: { path: /./, status: 503 } });
      const before = await run(s, { fail: { path: /./, status: 503 }, concurrency: 1 });
      expect(after.used).toBe(before.used);
      expect(stable(after.result)).toEqual(stable(before.result));
    }
  });

  it('exchanges one OAuth token, as one by one does', async () => {
    for (const s of SCENARIOS.slice(1, 5)) {
      const after = await run(s, { oauth: true });
      expect(after.result.isError).toBe(false);
      expect(after.upstream.fake.tokenExchanges).toBe(1);
      expect(after.used).toBe(s.requests + 1);
    }
  });
});

it('worst case: update_offers plans 10 offers with 10 reads, one by one, and may send one write', async () => {
  const upstream = new WorstCaseMirakl({ now: NOW, latencyMs: 2 });
  const ctx = testContext({ fetch: upstream.fetch, now: NOW });
  const offers = Array.from({ length: 10 }, (_, i) => ({ offer_id: 3001 + i, price: 11 }));
  await updateOffers.write?.plan({ connection: 'seller', offers } as never, ctx);
  expect([upstream.spans.length, upstream.depth]).toEqual([10, 10]);
  expect(updateOffers.cost).toBe(11);
});

it('says how many shops were read, not how many fall in the window, of the total', async () => {
  const upstream = new WorstCaseMirakl({ now: NOW });
  const t = await connect(upstream.fake, undefined, { now: NOW, fetch: upstream.fetch });
  const r = await t.call('report_what_changed', {
    updated_from: recent,
    updated_to: new Date(NOW - 3 * 86_400_000 + 1_000).toISOString(),
  });
  expect(r.isError, r.text).toBe(false);
  expect(r.text).toContain('Read 100 shop(s) of 500');
});
