// SPDX-License-Identifier: Apache-2.0
// Shop allowlist (ADR-0018): every tool against {no allowlist, allowlist with the shop, without it, with several}.
import { describe, expect, it } from 'vitest';
import {
  type Connection,
  connectionProblems,
  describeConnection,
  ErrorCode,
  makeConnection,
  READ_TOOLS,
  Secret,
  ToolRegistry,
} from '../src/index.ts';
import {
  FAKE_API_BASE,
  FAKE_OPERATOR_KEY,
  FakeMirakl,
  operatorConnection,
  sellerConnection,
} from './harness/index.ts';
import { type Connected, connect } from './helpers.ts';

const NOW = Date.parse('2026-12-11T12:00:00Z');
const RECENT = '2026-12-01T00:00:00Z';

const operatorWith = (shopAllowlist?: readonly number[]): Connection =>
  makeConnection({
    name: 'default',
    apiBase: FAKE_API_BASE,
    role: 'operator',
    auth: { kind: 'bearer', secret: new Secret(FAKE_OPERATOR_KEY) },
    accounting: true,
    customerData: false,
    ...(shopAllowlist === undefined ? {} : { shopAllowlist }),
  });

async function run(
  allowlist: readonly number[] | undefined,
  tool: string,
  args: Record<string, unknown>,
  fake = new FakeMirakl(),
) {
  const t: Connected = await connect(fake, [operatorWith(allowlist)], { now: NOW });
  const result = await t.call(tool, args);
  const def = READ_TOOLS.find((d) => d.name === tool);
  // Declared cost is a ceiling, with or without an allowlist.
  expect(fake.apiRequests.length).toBeLessThanOrEqual(def?.cost ?? 0);
  return { result, fake };
}

const errorCode = (r: {
  structured: Record<string, unknown> | undefined;
  meta: Record<string, unknown> | undefined;
}) => (r.meta?.['mirakl-bridge/error'] as { code?: string } | undefined)?.code;

/** Every shop_id anywhere in a structured result. */
function shopIdsIn(value: unknown, out = new Set<number>()): Set<number> {
  if (Array.isArray(value)) for (const v of value) shopIdsIn(v, out);
  else if (value !== null && typeof value === 'object')
    for (const [k, v] of Object.entries(value)) {
      if (k === 'shop_id' && typeof v === 'number') out.add(v);
      else shopIdsIn(v, out);
    }
  return out;
}

const filterOf = (fake: FakeMirakl, path: string, param: string): string[] =>
  fake.apiRequests.filter((r) => r.path === path).map((r) => r.query.get(param) ?? '');

/** The filter tools: how to ask for a shop, where it goes upstream, and whether the upstream filter takes many. */
interface FilterSpec {
  readonly tool: string;
  readonly base: Record<string, unknown>;
  readonly arg: 'shop_ids' | 'shop_id';
  readonly path: string;
  readonly param: string | undefined;
  /** The tool filters the OF51 export rows itself (no upstream parameter). */
  readonly many: boolean;
}
const FILTER: readonly FilterSpec[] = [
  { tool: 'list_shops', base: {}, arg: 'shop_ids', path: '/shops', param: 'shop_ids', many: true },
  { tool: 'search_orders', base: {}, arg: 'shop_ids', path: '/orders', param: 'shop_ids', many: true },
  {
    tool: 'get_product_offers',
    base: { product_skus: ['PRD-TENT-2P', 'PRD-LAMP-01'], all_offers: true },
    arg: 'shop_ids',
    path: '/products/offers',
    param: 'shop_ids',
    many: true,
  },
  {
    tool: 'list_offers',
    base: { updated_from: RECENT },
    arg: 'shop_ids',
    path: '/offers/export',
    param: undefined,
    many: true,
  },
  {
    tool: 'report_orders_at_risk',
    base: {},
    arg: 'shop_ids',
    path: '/orders',
    param: 'shop_ids',
    many: true,
  },
  {
    tool: 'report_what_changed',
    base: { updated_from: '2026-12-05T00:00:00Z' },
    arg: 'shop_ids',
    path: '/orders',
    param: 'shop_ids',
    many: true,
  },
  { tool: 'get_shop', base: {}, arg: 'shop_id', path: '/shops', param: 'shop_ids', many: false },
  {
    tool: 'list_product_imports',
    base: {},
    arg: 'shop_id',
    path: '/products/imports',
    param: 'shop_id',
    many: false,
  },
  {
    tool: 'list_accounting_documents',
    base: {},
    arg: 'shop_id',
    path: '/invoices',
    param: 'shop',
    many: false,
  },
  {
    tool: 'report_import_triage',
    base: { updated_from: RECENT },
    arg: 'shop_id',
    path: '/products/imports',
    param: 'shop_id',
    many: false,
  },
  {
    tool: 'report_shop_health',
    base: {},
    arg: 'shop_id',
    path: '/orders',
    param: 'shop_ids',
    many: true,
  },
];

const ask = (spec: FilterSpec, shops: readonly number[] | undefined): Record<string, unknown> =>
  shops === undefined
    ? spec.base
    : { ...spec.base, [spec.arg]: spec.arg === 'shop_id' ? shops[0] : [...shops] };

describe.each(FILTER)('filter tool $tool', (spec) => {
  it('without an allowlist asks for what it is told and sends no shop filter when none is given', async () => {
    const needsShop = spec.tool === 'get_shop';
    const { result, fake } = await run(undefined, spec.tool, ask(spec, needsShop ? [2001] : undefined));
    expect(result.isError).toBe(false);
    if (!needsShop && spec.param !== undefined)
      expect(filterOf(fake, spec.path, spec.param).every((v) => v === '')).toBe(true);
  });

  it('with the shop in the allowlist sends only that shop upstream', async () => {
    const { result, fake } = await run([2001, 2003], spec.tool, ask(spec, [2001]));
    expect(result.isError).toBe(false);
    if (spec.param !== undefined)
      for (const v of filterOf(fake, spec.path, spec.param)) expect(['2001', '']).toContain(v);
    expect(shopIdsIn(result.structured).has(2002)).toBe(false);
  });

  it('refuses a shop outside the allowlist before any request', async () => {
    const { result, fake } = await run([2002], spec.tool, ask(spec, [2001]));
    expect(result.isError).toBe(true);
    expect(errorCode(result)).toBe(ErrorCode.ShopNotGranted);
    expect(result.text).toContain('not among the shops this grant allows');
    expect(fake.apiRequests).toHaveLength(0);
  });

  it('refuses a list that holds one shop outside the allowlist', async () => {
    if (spec.arg !== 'shop_ids') return;
    const { result, fake } = await run([2001], spec.tool, ask(spec, [2001, 2002]));
    expect(errorCode(result)).toBe(ErrorCode.ShopNotGranted);
    expect(fake.apiRequests).toHaveLength(0);
  });

  it('with no shop given uses the allowlist (several) or its only shop, never unfiltered', async () => {
    const several = await run([2001, 2002], spec.tool, spec.base);
    if (spec.many) {
      expect(several.result.isError).toBe(false);
      if (spec.param !== undefined) {
        const sent = filterOf(several.fake, spec.path, spec.param);
        expect(sent.length).toBeGreaterThan(0);
        for (const v of sent) expect(v).toBe('2001,2002');
      }
    } else {
      // A single-shop upstream filter: several granted shops and none given is refused, unfiltered is never sent.
      expect(several.result.isError).toBe(true);
      expect(errorCode(several.result)).toBe(ErrorCode.InputInvalid);
      expect(several.result.text).toContain('Give shop_id');
      expect(several.fake.apiRequests).toHaveLength(0);
    }
    const one = await run([2001], spec.tool, spec.base);
    expect(one.result.isError).toBe(false);
    if (spec.param !== undefined)
      for (const v of filterOf(one.fake, spec.path, spec.param)) expect(v).toBe('2001');
    expect(shopIdsIn(one.result.structured).has(2002)).toBe(false);
  });

  it('shows nothing of a shop outside a several-shop allowlist', async () => {
    if (spec.tool === 'get_shop') return;
    const { result } = await run(
      [2001, 2003],
      spec.tool,
      spec.tool === 'list_product_imports' || !spec.many ? ask(spec, [2001]) : spec.base,
    );
    expect(result.isError).toBe(false);
    expect(shopIdsIn(result.structured).has(2002)).toBe(false);
    expect(result.text).not.toContain('Lumen Home Goods');
  });
});

describe('filter tools: shop_name resolves among the granted shops only', () => {
  it('a name that only matches a shop outside the grant is not found, and does not say the shop exists', async () => {
    const { result } = await run([2001], 'search_orders', { shop_name: 'Lumen Home Goods' });
    expect(result.isError).toBe(true);
    expect(errorCode(result)).toBe(ErrorCode.NotFound);
    expect(result.text).not.toContain('2002');
  });

  it('a granted name works', async () => {
    const { result, fake } = await run([2001, 2002], 'search_orders', { shop_name: 'Lumen Home Goods' });
    expect(result.isError).toBe(false);
    expect(filterOf(fake, '/orders', 'shop_ids')).toEqual(['2002']);
  });
});

describe('filter tools drop rows of other shops even if upstream sends them (fail closed)', () => {
  it('search_orders keeps only granted rows and says so with a count', async () => {
    // An upstream that ignores the filter: every order comes back.
    const leaky = new FakeMirakl();
    const ignore = leaky.fetch;
    (leaky as { fetch: unknown }).fetch = async (input: string, init?: RequestInit) => {
      const url = new URL(input);
      url.searchParams.delete('shop_ids');
      return ignore(url.toString(), init);
    };
    const { result } = await run([2001], 'search_orders', {}, leaky);
    expect(shopIdsIn(result.structured)).toEqual(new Set([2001]));
    expect(result.text).toContain('left out because their shop is missing or not among the shops');
  });
});

/** Single-record tools: the record of a granted shop, and the record of another shop. */
interface CheckSpec {
  readonly tool: string;
  readonly own: Record<string, unknown>;
  readonly foreign: Record<string, unknown>;
  /** A request for a record that does not exist at all. */
  readonly missing?: Record<string, unknown>;
  /** Strings of the own record that must never appear when it is refused. */
  readonly secrets: readonly string[];
}
const CHECK: readonly CheckSpec[] = [
  {
    tool: 'get_order',
    own: { order_id: 'ORD-1001-A' },
    foreign: { order_id: 'ORD-1001-B' },
    missing: { order_id: 'ORD-9999-Z' },
    secrets: ['ORD-1001-B', 'Lumen Home Goods'],
  },
  {
    tool: 'diagnose_order',
    own: { order_id: 'ORD-1001-A' },
    foreign: { order_id: 'ORD-1001-B' },
    missing: { order_id: 'ORD-9999-Z' },
    secrets: ['ORD-1001-B', 'Lumen Home Goods'],
  },
  {
    tool: 'get_offer',
    own: { offer_id: 3001 },
    foreign: { offer_id: 3101 },
    secrets: ['LH-LAMP-01', 'Lumen Home Goods', 'PRD-LAMP-01'],
  },
  {
    tool: 'get_import_status',
    own: { kind: 'products', import_id: 5001 },
    foreign: { kind: 'products', import_id: 5002 },
    secrets: ['Lines in error', 'FAILED'],
  },
  {
    tool: 'get_thread',
    own: { thread_id: 'a1f0c3e2-0001-4b7a-9c11-000000000001' },
    foreign: { thread_id: 'a1f0c3e2-0002-4b7a-9c11-000000000002' },
    secrets: ['lamp shade', 'Lumen Home Goods'],
  },
];

describe.each(CHECK)('check tool $tool', (spec) => {
  it('without an allowlist reads either record', async () => {
    expect((await run(undefined, spec.tool, spec.own)).result.isError).toBe(false);
    expect((await run(undefined, spec.tool, spec.foreign)).result.isError).toBe(false);
  });

  it('with the shop in the allowlist (alone or with others) returns the record', async () => {
    expect((await run([2001], spec.tool, spec.own)).result.isError).toBe(false);
    expect((await run([2001, 2002], spec.tool, spec.own)).result.isError).toBe(false);
    expect((await run([2001, 2002], spec.tool, spec.foreign)).result.isError).toBe(false);
  });

  it('with the shop outside the allowlist answers not found and returns nothing of the record', async () => {
    const { result } = await run([2001], spec.tool, spec.foreign);
    expect(result.isError).toBe(true);
    expect(errorCode(result)).toBe(ErrorCode.NotFound);
    expect(result.structured?.['shop']).toBeUndefined();
    for (const s of spec.secrets) expect(result.text).not.toContain(s);
    expect(JSON.stringify(result.structured ?? {})).not.toContain('2002');
    expect(JSON.stringify(result.meta ?? {})).not.toContain('Lumen');
  });

  it('answers a foreign record and a missing one alike where both reach the shop check', async () => {
    if (spec.missing === undefined) return;
    const foreign = await run([2001], spec.tool, spec.foreign);
    const missing = await run([2001], spec.tool, spec.missing);
    expect(errorCode(foreign.result)).toBe(errorCode(missing.result));
    expect(foreign.result.text).toBe(missing.result.text);
  });
});

describe('check tools: records and rows without a shop fail closed', () => {
  it('get_offer refuses an offer that carries no shop id', async () => {
    const fake = new FakeMirakl();
    const real = fake.fetch;
    (fake as { fetch: unknown }).fetch = async (input: string, init?: RequestInit) => {
      const res = await real(input, init);
      if (!/\/offers\/3001$/.test(new URL(input).pathname)) return res;
      const body = (await res.json()) as Record<string, unknown>;
      const { shop_id: _s, ...rest } = body;
      return new Response(JSON.stringify(rest), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    };
    const { result } = await run([2001], 'get_offer', { offer_id: 3001 }, fake);
    expect(errorCode(result)).toBe(ErrorCode.NotFound);
    expect(result.text).not.toContain('PP-TENT-2P');
  });

  it('get_order by commercial id shows only the orders of granted shops', async () => {
    const { result } = await run([2001], 'get_order', { commercial_id: 'ORD-1001' });
    expect(result.isError).toBe(false);
    expect(result.text).toContain('ORD-1001-A');
    expect(result.text).not.toContain('ORD-1001-B');
    expect(result.text).toContain('Only the seller orders of the shops this grant allows are shown');
    const none = await run([2003], 'get_order', { commercial_id: 'ORD-1001' });
    expect(errorCode(none.result)).toBe(ErrorCode.NotFound);
  });

  it('get_order reads no shipment or return of an order that is not shown', async () => {
    const { result, fake } = await run(
      [2002],
      'get_order',
      {
        commercial_id: 'ORD-1001',
        include_returns: true,
      },
      new FakeMirakl(),
    );
    expect(result.isError).toBe(false);
    expect(JSON.stringify(result.structured)).not.toContain('ORD-1001-A');
    expect(fake.apiRequests.length).toBeGreaterThan(0);
  });

  it('get_import_status reads the error report only after the shop check', async () => {
    const { result, fake } = await run([2001], 'get_import_status', { kind: 'products', import_id: 5002 });
    expect(errorCode(result)).toBe(ErrorCode.NotFound);
    expect(fake.apiRequests.some((r) => r.path.endsWith('error_report'))).toBe(false);
  });

  it('get_import_status of a shop-less operator import is not shop checked', async () => {
    const { result } = await run([2001], 'get_import_status', { kind: 'hierarchies', import_id: 1 });
    // The fake has no such import: upstream answers, the shop check is not what refuses.
    expect(errorCode(result)).not.toBe(ErrorCode.ShopNotGranted);
  });

  it('get_thread refuses a thread whose participants name no shop, or a shop outside the grant', async () => {
    const fake = new FakeMirakl();
    const real = fake.fetch;
    (fake as { fetch: unknown }).fetch = async (input: string, init?: RequestInit) => {
      const res = await real(input, init);
      if (!/\/inbox\/threads\/[0-9a-f-]+$/.test(new URL(input).pathname)) return res;
      const body = (await res.json()) as { current_participants: Array<{ type: string }> };
      body.current_participants = body.current_participants.filter((p) => p.type !== 'SHOP');
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    };
    const { result } = await run(
      [2001],
      'get_thread',
      { thread_id: 'a1f0c3e2-0001-4b7a-9c11-000000000001' },
      fake,
    );
    expect(errorCode(result)).toBe(ErrorCode.NotFound);
  });
});

describe('hidden tools', () => {
  const HIDDEN = ['list_shipments', 'list_returns', 'list_threads'];

  it('are exactly the list tools that cannot be filtered by shop', () => {
    expect(
      READ_TOOLS.filter((t) => t.shopScope === 'hidden')
        .map((t) => t.name)
        .sort(),
    ).toEqual([...HIDDEN].sort());
  });

  it('are not selected when the caller is shop scoped, and everything else still is', () => {
    const r = new ToolRegistry();
    for (const t of READ_TOOLS) r.register(t);
    const scoped = r.select({ shopScoped: true }).map((t) => t.name);
    for (const h of HIDDEN) expect(scoped).not.toContain(h);
    expect(scoped).toHaveLength(READ_TOOLS.length - HIDDEN.length);
    expect(r.select().map((t) => t.name)).toEqual(expect.arrayContaining(HIDDEN));
    expect(r.select({ shopScoped: false }).map((t) => t.name)).toEqual(expect.arrayContaining(HIDDEN));
  });

  it.each(HIDDEN)('%s works without an allowlist and refuses with one, before any request', async (tool) => {
    const open = await run(undefined, tool, {});
    expect(open.result.isError).toBe(false);
    const narrowed = await run([2001, 2002], tool, {});
    expect(narrowed.result.isError).toBe(true);
    expect(errorCode(narrowed.result)).toBe(ErrorCode.ToolDisabled);
    expect(narrowed.fake.apiRequests).toHaveLength(0);
  });

  it('are skipped by the reports that read them, with a stated reason', async () => {
    const { result } = await run([2001, 2002], 'report_what_changed', {
      updated_from: '2026-12-05T00:00:00Z',
    });
    expect(result.isError).toBe(false);
    const coverage = (result.structured?.['coverage'] ?? []) as Array<{
      part: string;
      status: string;
      detail: string;
    }>;
    const threads = coverage.find((c) => c.part === 'message threads');
    expect(threads?.status).toBe('not granted');
    expect(threads?.detail).toContain('cannot be filtered by shop');
  });
});

describe('import parts of composite reports (one shop filter upstream)', () => {
  type Cov = Array<{ part: string; status: string; detail: string }>;
  const IMPORT_PATHS = ['/products/imports', '/offers/imports'];
  const REPORTS: ReadonlyArray<[string, Record<string, unknown>]> = [
    ['report_what_changed', { updated_from: '2026-12-05T00:00:00Z' }],
    ['report_shop_health', {}],
  ];

  it.each(REPORTS)(
    '%s skips them for several granted shops, never reading unfiltered',
    async (tool, args) => {
      const { result, fake } = await run([2001, 2002], tool, args);
      expect(result.isError).toBe(false);
      expect(fake.apiRequests.filter((r) => IMPORT_PATHS.includes(r.path))).toHaveLength(0);
      const coverage = (result.structured?.['coverage'] ?? []) as Cov;
      for (const part of ['product imports', 'offer imports']) {
        const row = coverage.find((c) => c.part === part);
        expect(row?.status).toBe('not granted');
        expect(row?.detail).toContain('filtered by one shop');
      }
    },
  );

  it.each(REPORTS)('%s filters them upstream by the one granted shop', async (tool, args) => {
    const { fake } = await run([2001], tool, args);
    const reads = fake.apiRequests.filter((r) => IMPORT_PATHS.includes(r.path));
    expect(reads.length).toBeGreaterThan(0);
    for (const r of reads) expect(r.query.get('shop_id')).toBe('2001');
  });

  it.each(REPORTS)('%s reads them without a shop filter when there is no allowlist', async (tool, args) => {
    const { fake } = await run(undefined, tool, args);
    const reads = fake.apiRequests.filter((r) => IMPORT_PATHS.includes(r.path));
    expect(reads.length).toBeGreaterThan(0);
    for (const r of reads) expect(r.query.get('shop_id')).toBeNull();
  });
});

describe('global tools', () => {
  const GLOBAL: ReadonlyArray<[string, Record<string, unknown>]> = [
    ['whoami', {}],
    ['list_hierarchies', {}],
    ['list_product_attributes', {}],
    ['list_value_lists', {}],
    ['list_reference_data', { kind: 'reasons' }],
  ];
  it.each(GLOBAL)('%s answers the same with or without an allowlist', async (tool, args) => {
    const open = await run(undefined, tool, args);
    const narrowed = await run([2001], tool, args);
    expect(open.result.isError).toBe(false);
    expect(narrowed.result.isError).toBe(false);
    if (tool !== 'whoami')
      expect(narrowed.result.structured?.['items']).toEqual(open.result.structured?.['items']);
  });

  it('whoami shows the allowlist and nothing else about shops', async () => {
    const { result } = await run([2002, 2001], 'whoami', { probe: false });
    expect(result.text).toContain('granted: 2001, 2002');
    expect(describeConnection(operatorWith([2002, 2001]))['shops']).toBe('granted: 2001, 2002');
    expect(describeConnection(operatorWith())['shops']).toBeUndefined();
  });
});

describe('every tool is covered', () => {
  it('this file has a case for each tool', () => {
    const covered = new Set<string>([
      ...FILTER.map((f) => f.tool),
      ...CHECK.map((c) => c.tool),
      'list_shipments',
      'list_returns',
      'list_threads',
      'whoami',
      'list_hierarchies',
      'list_product_attributes',
      'list_value_lists',
      'list_reference_data',
    ]);
    expect(READ_TOOLS.map((t) => t.name).filter((n) => !covered.has(n))).toEqual([]);
    for (const t of READ_TOOLS) {
      const spec = FILTER.some((f) => f.tool === t.name)
        ? 'filter'
        : CHECK.some((c) => c.tool === t.name)
          ? 'check'
          : ['list_shipments', 'list_returns', 'list_threads'].includes(t.name)
            ? 'hidden'
            : 'global';
      expect(t.shopScope, t.name).toBe(spec);
    }
  });
});

describe('customer data and accounting stay per connection', () => {
  it('customer data is off unless the connection turns it on, allowlist or not', async () => {
    const off = await run([2001, 2002], 'search_orders', {});
    expect(off.result.text).not.toContain('Robin');
    expect(off.result.text).not.toContain('customer_name');
    const t = await connect(
      new FakeMirakl(),
      [
        makeConnection({
          name: 'default',
          apiBase: FAKE_API_BASE,
          role: 'operator',
          auth: { kind: 'bearer', secret: new Secret(FAKE_OPERATOR_KEY) },
          customerData: true,
          shopAllowlist: [2001],
        }),
      ],
      { now: NOW },
    );
    const on = await t.call('search_orders', {});
    expect(on.text).toContain('Robin');
    expect(shopIdsIn(on.structured)).toEqual(new Set([2001]));
  });

  it('accounting stays off without the switch even with an allowlist', async () => {
    const t = await connect(
      new FakeMirakl(),
      [
        makeConnection({
          name: 'default',
          apiBase: FAKE_API_BASE,
          role: 'operator',
          auth: { kind: 'bearer', secret: new Secret(FAKE_OPERATOR_KEY) },
          shopAllowlist: [2001],
        }),
      ],
      { now: NOW },
    );
    const r = await t.call('list_accounting_documents', { shop_id: 2001 });
    expect(errorCode(r)).toBe(ErrorCode.ToolDisabled);
    expect(t.fake.apiRequests).toHaveLength(0);
  });
});

describe('connection allowlist', () => {
  const base = operatorConnection();
  const check = (c: Partial<Connection>) =>
    connectionProblems({ ...base, ...c } as Omit<Connection, 'credentialId'>);

  it('is validated', () => {
    expect(check({ shopAllowlist: [2001, 2002] })).toEqual([]);
    expect(check({ shopAllowlist: [] }).join()).toMatch(/at least one shop/);
    expect(check({ shopAllowlist: [0] }).join()).toMatch(/positive integers/);
    expect(check({ shopAllowlist: [1.5] }).join()).toMatch(/positive integers/);
    expect(check({ shopAllowlist: [2001, 2001] }).join()).toMatch(/unique/);
    expect(check({ shopAllowlist: Array.from({ length: 1001 }, (_, i) => i + 1) }).join()).toMatch(
      /at most 1000/,
    );
    expect(check({ shopAllowlist: Array.from({ length: 1000 }, (_, i) => i + 1) })).toEqual([]);
    const seller = sellerConnection();
    expect(
      connectionProblems({ ...seller, shopAllowlist: [2001] } as Omit<Connection, 'credentialId'>).join(),
    ).toMatch(/operator role/);
  });

  it('is kept sorted and frozen', () => {
    const c = operatorWith([2003, 2001, 2002]);
    expect(c.shopAllowlist).toEqual([2001, 2002, 2003]);
    expect(Object.isFrozen(c.shopAllowlist)).toBe(true);
    expect(() => operatorWith([])).toThrow(/at least one shop/);
  });

  it('is shown as a count when long', () => {
    const many = Array.from({ length: 50 }, (_, i) => i + 1);
    expect(describeConnection(operatorWith(many))['shops']).toMatch(/^granted: 50 shops \(first 20: 1, 2,/);
  });

  it('allowlists above one filter must be narrowed by the caller', async () => {
    const many = Array.from({ length: 150 }, (_, i) => 2000 + i);
    const t = await connect(new FakeMirakl(), [operatorWith(many)], { now: NOW });
    const r = await t.call('search_orders', {});
    expect(errorCode(r)).toBe(ErrorCode.InputInvalid);
    expect(t.fake.apiRequests).toHaveLength(0);
    const ok = await t.call('search_orders', { shop_ids: [2001] });
    expect(ok.isError).toBe(false);
  });
});

describe('marketplace-wide export sizes stay hidden from a narrowed grant (review core #1)', () => {
  const everything = (r: { text: string; structured: unknown; meta: unknown }) =>
    JSON.stringify([r.text, r.structured, r.meta]);

  it('list_offers: an open grant sees the rows read, a narrowed one only what matched', async () => {
    const open = await run(undefined, 'list_offers', { updated_from: RECENT });
    const total = open.result.structured?.['rowsRead'] as number;
    expect(total).toBeGreaterThan(1);
    expect(open.result.text).toContain(`${total} row(s) read`);

    const narrowed = await run([2002], 'list_offers', { updated_from: RECENT, shop_ids: [2002] });
    expect(narrowed.result.isError).toBe(false);
    const matched = narrowed.result.structured?.['rowsMatched'] as number;
    expect(matched).toBeLessThan(total);
    const seen = everything(narrowed.result);
    expect(seen).not.toContain('rowsRead');
    expect(seen).not.toContain('exportTruncated');
    expect(seen).not.toContain('row(s) read');
    expect(seen).not.toContain(`${total} row`);
  });

  it('report_what_changed: the offers part states no export size for a narrowed grant', async () => {
    const offersPart = (structured: Record<string, unknown> | undefined) =>
      ((structured?.['coverage'] ?? []) as Array<{ part: string; detail: string }>).find(
        (c) => c.part === 'offers',
      );
    const args = { updated_from: '2026-12-05T00:00:00Z' };
    const open = await run(undefined, 'report_what_changed', args);
    expect(offersPart(open.result.structured)?.detail).toContain('export row(s)');
    const narrowed = await run([2002], 'report_what_changed', args);
    expect(offersPart(narrowed.result.structured)?.detail).toMatch(/^Counted \d+ changed offer\(s\)/);
    expect(everything(narrowed.result)).not.toContain('export row');
  });
});

describe('registry', () => {
  it('refuses a tool without a valid shopScope', async () => {
    const { z } = await import('zod');
    const r = new ToolRegistry();
    const base = {
      title: 'X',
      description: 'A test tool that does a thing.',
      group: 'orders' as const,
      roles: ['operator' as const],
      cost: 1,
      kind: 'read' as const,
      inputSchema: z.object({}),
      handler: async () => ({ text: '' }),
    };
    expect(() => r.register({ ...base, name: 'no_scope' } as never)).toThrow(/shopScope/);
    expect(() => r.register({ ...base, name: 'bad_scope', shopScope: 'all' } as never)).toThrow(/shopScope/);
    expect(() => r.register({ ...base, name: 'good_scope', shopScope: 'filter' })).not.toThrow();
  });
});
