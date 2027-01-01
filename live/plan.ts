// SPDX-License-Identifier: Apache-2.0
// What the live suite calls: every read tool, with ids taken from the answers before it, so it needs no knowledge of
// the instance. A step that has nothing to read, or that the credential may not read, is skipped with its reason:
// never passed in silence. scripts/test/live-plan.test.ts runs the same plan on the fake marketplace.

export type Args = Record<string, unknown>;
type Row = Record<string, unknown>;

export interface Answer {
  readonly isError: boolean;
  /** Our own error code (`MB_...`), when the call failed. */
  readonly code: string | undefined;
  readonly structured: Row | undefined;
}

/** What earlier answers told. Kept in memory for the run: never printed or written. */
export interface Facts {
  role?: 'operator' | 'seller';
  /** The version of mirakl-bridge that answered. */
  version?: string;
  orderId?: string;
  sku?: string;
  offerId?: number;
  shopId?: number;
  threadId?: string;
  valueList?: string;
  productImport?: number | string;
  offerImport?: number | string;
}

export class Skip {
  readonly reason: string;
  constructor(reason: string) {
    this.reason = reason;
  }
}

export interface Step {
  readonly tool: string;
  /** Tells two steps of one tool apart. Ours, never upstream text. */
  readonly label?: string;
  /** Only for this role; a step for the other role is skipped. */
  readonly role?: 'operator';
  readonly args: (facts: Facts, now: number) => Args | Skip;
  /** Problems in the answer, in words that carry no data. */
  readonly check?: (structured: Row) => string[];
  readonly learn?: (structured: Row, facts: Facts) => void;
}

const DAY_MS = 86_400_000;
const daysAgo = (now: number, days: number): string => new Date(now - days * DAY_MS).toISOString();
const rows = (s: Row, key = 'items'): Row[] => (Array.isArray(s[key]) ? (s[key] as Row[]) : []);
const text = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? v : undefined);
const whole = (v: unknown): number | undefined => (typeof v === 'number' ? v : undefined);
const id = (v: unknown): number | string | undefined => whole(v) ?? text(v);
const first = <T>(list: Row[], key: string, read: (v: unknown) => T | undefined): T | undefined => {
  for (const row of list) {
    const found = read(row[key]);
    if (found !== undefined) return found;
  }
  return undefined;
};

/** Every row has these fields, as text or a number. */
const needs =
  (key: string, ...fields: string[]) =>
  (s: Row): string[] => {
    if (!Array.isArray(s[key])) return [`no list "${key}"`];
    return fields
      .filter((f) => rows(s, key).some((r) => id(r[f]) === undefined))
      .map((f) => `a row of "${key}" has no "${f}"`);
  };
const given = <T>(value: T | undefined, what: string, args: (v: T) => Args): Args | Skip =>
  value === undefined ? new Skip(`the instance showed no ${what}`) : args(value);
const importList = (kind: 'products' | 'offers', key: 'productImport' | 'offerImport'): Step => ({
  tool: 'list_product_imports',
  label: kind,
  args: () => ({ kind }),
  check: needs('items', 'import_id'),
  learn: (s, f) => {
    const found = first(rows(s), 'import_id', id);
    if (found !== undefined) f[key] = found;
  },
});

/** In order: a step may use what the steps before it learned. */
export const LIVE_PLAN: readonly Step[] = [
  {
    tool: 'whoami',
    args: () => ({}),
    check: (s) =>
      (s['check'] as Row | undefined)?.['status'] === 'ok' ? [] : ['the connection check is not ok'],
    learn: (s, f) => {
      const role = (s['connection'] as Row | undefined)?.['role'];
      if (role === 'operator' || role === 'seller') f.role = role;
      const version = text(s['version']);
      if (version !== undefined && /^[\w.+-]{1,40}$/.test(version)) f.version = version;
    },
  },
  {
    tool: 'search_orders',
    args: () => ({ limit: 5 }),
    check: needs('items', 'order_id', 'state'),
    learn: (s, f) => {
      const order = first(rows(s), 'order_id', text);
      if (f.orderId === undefined && order !== undefined) f.orderId = order;
      const shop = first(rows(s), 'shop_id', whole);
      if (shop !== undefined) f.shopId = shop;
    },
  },
  {
    tool: 'get_order',
    args: (f) =>
      given(f.orderId, 'order', (order_id) => ({ order_id, include_documents: true, include_returns: true })),
    check: needs('orders', 'order_id', 'state'),
    learn: (s, f) => {
      const sku = first(rows(s, 'lines'), 'product_sku', text);
      if (sku !== undefined) f.sku = sku;
      const offer = first(rows(s, 'lines'), 'offer_id', whole);
      if (offer !== undefined) f.offerId = offer;
    },
  },
  {
    tool: 'diagnose_order',
    args: (f) => given(f.orderId, 'order', (order_id) => ({ order_id })),
    check: needs('checks', 'check', 'status'),
  },
  { tool: 'list_shipments', args: () => ({ limit: 5 }), check: needs('items') },
  { tool: 'list_returns', args: () => ({ limit: 5 }), check: needs('items') },
  {
    tool: 'list_shops',
    role: 'operator',
    args: () => ({ limit: 5 }),
    check: needs('items', 'shop_id', 'state'),
    learn: (s, f) => {
      const shop = first(rows(s), 'shop_id', whole);
      if (f.shopId === undefined && shop !== undefined) f.shopId = shop;
    },
  },
  {
    tool: 'get_shop',
    args: (f) =>
      f.role === 'seller'
        ? {}
        : given(f.shopId, 'shop', (shop_id) => ({ shop_id, include_documents: false })),
    check: (s) => (id((s['shop'] as Row | undefined)?.['shop_id']) === undefined ? ['no shop id'] : []),
  },
  {
    tool: 'list_offers',
    args: (f, now) => (f.role === 'seller' ? { limit: 5 } : { limit: 5, updated_from: daysAgo(now, 1) }),
    check: needs('items', 'offer_id'),
    learn: (s, f) => {
      const sku = first(rows(s), 'product_sku', text);
      if (f.sku === undefined && sku !== undefined) f.sku = sku;
      const offer = first(rows(s), 'offer_id', whole);
      if (offer !== undefined) f.offerId = offer;
    },
  },
  {
    tool: 'get_product_offers',
    args: (f) => given(f.sku, 'product', (sku) => ({ product_skus: [sku], all_offers: true })),
    check: needs('items', 'offer_id'),
  },
  {
    tool: 'get_offer',
    args: (f) => given(f.offerId, 'offer', (offer_id) => ({ offer_id })),
    check: (s) => (id((s['offer'] as Row | undefined)?.['offer_id']) === undefined ? ['no offer id'] : []),
  },
  { tool: 'list_hierarchies', args: () => ({ max_level: 1 }), check: needs('items', 'code') },
  {
    tool: 'list_product_attributes',
    args: () => ({ max_level: 1 }),
    check: needs('items', 'code'),
    learn: (s, f) => {
      const list = first(rows(s), 'value_list', text);
      if (list !== undefined) f.valueList = list;
    },
  },
  {
    tool: 'list_value_lists',
    args: (f) => given(f.valueList, 'attribute with a value list', (code) => ({ code })),
    check: needs('items', 'code'),
  },
  { tool: 'list_reference_data', args: () => ({ kind: 'reasons' }), check: needs('items', 'code') },
  importList('products', 'productImport'),
  importList('offers', 'offerImport'),
  {
    tool: 'get_import_status',
    label: 'products',
    args: (f) => given(f.productImport, 'product import', (import_id) => ({ kind: 'products', import_id })),
    check: needs('fields', 'field'),
  },
  {
    tool: 'get_import_status',
    label: 'offers',
    args: (f) => given(f.offerImport, 'offer import', (import_id) => ({ kind: 'offers', import_id })),
    check: needs('fields', 'field'),
  },
  {
    tool: 'list_threads',
    args: () => ({ limit: 5 }),
    check: needs('items', 'thread_id'),
    learn: (s, f) => {
      const thread = first(rows(s), 'thread_id', text);
      if (thread !== undefined) f.threadId = thread;
    },
  },
  {
    tool: 'get_thread',
    args: (f) => given(f.threadId, 'message thread', (thread_id) => ({ thread_id })),
    check: needs('messages', 'message_id'),
  },
  { tool: 'list_accounting_documents', args: () => ({ limit: 5 }), check: needs('items') },
  {
    tool: 'report_shop_health',
    role: 'operator',
    args: () => ({ limit: 5 }),
    check: needs('coverage', 'part', 'status'),
  },
  { tool: 'report_import_triage', args: () => ({ limit: 5 }), check: needs('coverage', 'part', 'status') },
  { tool: 'report_orders_at_risk', args: () => ({ limit: 5 }), check: needs('coverage', 'part', 'status') },
  {
    tool: 'report_what_changed',
    args: (_, now) => ({ updated_from: daysAgo(now, 1), limit: 5 }),
    check: needs('counts', 'part', 'changed'),
  },
  {
    tool: 'report_what_changed',
    label: 'past window',
    args: (_, now) => ({ updated_from: daysAgo(now, 3), updated_to: daysAgo(now, 1), limit: 5 }),
    check: needs('counts', 'part', 'changed'),
  },
];

/** Answers that say the instance or the credential does not offer something: not a failure, and not a pass. */
const REFUSALS: ReadonlySet<string> = new Set([
  'MB_UPSTREAM_FORBIDDEN',
  'MB_ROLE_UNSUPPORTED',
  'MB_TOOL_DISABLED',
]);

export interface Outcome {
  readonly step: string;
  readonly status: 'passed' | 'skipped' | 'failed';
  /** A reason, problem or error code. Ours: nothing the instance returned. */
  readonly detail: string;
}

export const stepName = (step: Step): string =>
  step.label === undefined ? step.tool : `${step.tool} (${step.label})`;

/** Runs one step. `offered` are the tools the server lists for this credential. */
export async function runStep(
  step: Step,
  facts: Facts,
  offered: ReadonlySet<string>,
  call: (tool: string, args: Args) => Promise<Answer>,
  now: number,
): Promise<Outcome> {
  const done = (status: Outcome['status'], detail = ''): Outcome => ({
    step: stepName(step),
    status,
    detail,
  });
  if (step.role !== undefined && facts.role !== undefined && facts.role !== step.role)
    return done('skipped', `${step.role} credentials only`);
  if (!offered.has(step.tool)) return done('skipped', 'the server does not offer it to this connection');
  const args = step.args(facts, now);
  if (args instanceof Skip) return done('skipped', args.reason);
  const answer = await call(step.tool, args);
  if (answer.isError) {
    const code = answer.code ?? 'error without a code';
    return REFUSALS.has(code) ? done('skipped', `refused: ${code}`) : done('failed', code);
  }
  if (answer.structured === undefined) return done('failed', 'no structured content');
  const problems = step.check?.(answer.structured) ?? [];
  if (problems.length > 0) return done('failed', problems.join('; '));
  // An optional API the instance does not have: the tool answers, and says so.
  if (answer.structured['available'] === false)
    return done('skipped', 'the instance does not offer this API');
  step.learn?.(answer.structured, facts);
  const part = rows(answer.structured, 'coverage').filter((c) => c['status'] !== 'read').length;
  return done('passed', part === 0 ? '' : `${part} part(s) not read in full`);
}

export interface RunInfo {
  readonly revision: string;
  readonly version: string;
  readonly date: string;
  readonly path: string;
  readonly role: string;
}

/** The evidence of one run, as Markdown: statuses only. No instance, id, name or value. */
export function evidence(info: RunInfo, outcomes: readonly Outcome[]): string {
  const count = (s: Outcome['status']) => outcomes.filter((o) => o.status === s).length;
  return [
    `### Live suite: ${count('passed')} passed, ${count('skipped')} skipped, ${count('failed')} failed`,
    '',
    `Version ${info.version}, suite at commit ${info.revision}, ${info.date}, ${info.role} credential, ${info.path}.`,
    '',
    '| Step | Result | Detail |',
    '|---|---|---|',
    ...outcomes.map((o) => `| ${o.step} | ${o.status} | ${o.detail} |`),
    '',
  ].join('\n');
}
