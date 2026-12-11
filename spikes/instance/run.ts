// SPDX-License-Identifier: Apache-2.0
// The instance spike (docs/tasks/phase-0/P0-02-spike-instance.md): read-only checks of the facts docs/RESEARCH.md marks
// to-verify, against an instance you may read.
//
//   MB_LIVE_URL=… MB_LIVE_TOKEN=… node spikes/instance/run.ts
//   (or MB_LIVE_API_KEY, or MB_LIVE_OAUTH_CLIENT_ID + MB_LIVE_OAUTH_CLIENT_SECRET [+ MB_LIVE_OAUTH_TOKEN_URL];
//    MB_LIVE_ROLE, MB_LIVE_SHOP_ID; MB_LIVE_HIERARCHY_IMPORT_ID, MB_LIVE_ATTRIBUTE_IMPORT_ID,
//    MB_LIVE_VALUE_LIST_IMPORT_ID for the operator synchronisation imports)
//
// It is built so that its output can never carry the instance's data: it reports HTTP statuses, content types, the
// NAMES of rate-limit headers, and whether fields from a fixed list are present (counts only). It never prints or
// saves values, ids, names, codes or the instance address. Ids it needs for follow-up calls stay in memory. Results
// go to spikes/instance/results/ (gitignored). Copy conclusions into docs/RESEARCH.md in your own words.
import { mkdirSync, writeFileSync } from 'node:fs';
import { liveSettings, setting } from '../../live/env.ts';
import { readonlyFetch } from '../../live/readonly-fetch.ts';
import {
  authorization,
  buildUrl,
  type Connection,
  type Operation,
  operations as ops,
  type QueryValue,
  USER_AGENT,
} from '../../packages/core/src/index.ts';
import { testContext } from '../../packages/core/test/harness/index.ts';

type Json = Record<string, unknown>;
const obj = (v: unknown): Json =>
  v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : {};
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

interface Probe {
  readonly check: string;
  readonly op: string;
  readonly status: number | 'refused' | 'network-error' | 'skipped';
  readonly contentType?: string;
  /** Names only, of headers that look like rate limiting. */
  readonly rateHeaders?: string[];
  /** field path → "present in k of n sampled items" */
  readonly fields?: Record<string, string>;
  readonly note?: string;
}

const settings = liveSettings();
if (settings === undefined) {
  console.error('spike: set MB_LIVE_URL and one MB_LIVE_* credential (see the header of this file).');
  process.exit(2);
}
const conn: Connection = settings.connection;
const fetchFn = readonlyFetch(conn.apiBase, conn.auth.kind === 'oauth2' ? conn.auth.tokenUrl : undefined);
const ctx = testContext({ fetch: fetchFn, connections: [conn], limits: { callBudget: 100 } });
const results: Probe[] = [];
const SAMPLE = 20;

/** A field path such as `customer.shipping_address.city`; `[]` steps into every item of an array. */
function presence(items: unknown[], paths: readonly string[]): Record<string, string> {
  const out: Record<string, string> = {};
  const sample = items.slice(0, SAMPLE);
  for (const path of paths) {
    let found = 0;
    for (const item of sample) {
      let current: unknown[] = [item];
      for (const step of path.split('.')) {
        current =
          step === '[]'
            ? current.flatMap((c) => arr(c))
            : current.map((c) => obj(c)[step]).filter((v) => v !== undefined && v !== null);
      }
      if (current.length > 0) found++;
    }
    out[path] = `${found} of ${sample.length}`;
  }
  return out;
}

async function probe(
  check: string,
  op: Operation,
  input: { path?: Record<string, string | number>; query?: Record<string, QueryValue> },
  read?: (body: unknown) => Pick<Probe, 'fields' | 'note'>,
): Promise<unknown> {
  let url: string;
  try {
    url = buildUrl(conn.apiBase, op, conn.role, input);
  } catch {
    results.push({ check, op: op.code, status: 'skipped', note: 'not available for this role' });
    return undefined;
  }
  let res: Response;
  try {
    res = await fetchFn(url, {
      method: 'GET',
      redirect: 'manual',
      headers: {
        Accept: op.response === 'text' ? 'text/csv, application/json;q=0.5, */*;q=0.1' : 'application/json',
        Authorization: await authorization(ctx, conn),
        'User-Agent': USER_AGENT,
      },
    });
  } catch (error) {
    const refused = error instanceof Error && error.message.startsWith('live:');
    results.push({ check, op: op.code, status: refused ? 'refused' : 'network-error' });
    return undefined;
  }
  const rateHeaders = [...res.headers.keys()].filter((h) => /rate|retry|limit|quota/i.test(h));
  const contentType = (res.headers.get('content-type') ?? '').split(';')[0]?.trim() ?? '';
  let body: unknown;
  if (op.response !== 'text' && contentType.includes('json')) body = await res.json().catch(() => undefined);
  else await res.body?.cancel();
  const extra = res.ok && read !== undefined ? read(body) : {};
  results.push({
    check,
    op: op.code,
    status: res.status,
    ...(contentType === '' ? {} : { contentType }),
    ...(rateHeaders.length > 0 ? { rateHeaders } : {}),
    ...extra,
  });
  return res.ok ? body : undefined;
}

// 1. Health and authentication.
await probe('health', ops.VERSION, {});
if (conn.role === 'seller') await probe('authenticated read (seller)', ops.ACCOUNT, {});
else await probe('authenticated read (operator)', ops.SHOPS, { query: { max: 1 } });

// 2. Orders and shipments.
const orders = arr(
  obj(
    await probe('orders', ops.ORDERS, { query: { max: SAMPLE } }, (b) => ({
      fields: presence(arr(obj(b)['orders']), [
        'commercial_id',
        'order_state_reason_code',
        'customer_debited_date',
        'shipping_deadline',
        'has_incident',
        'customer_notification_email',
        'customer.customer_id',
        'customer.firstname',
        'customer.shipping_address.street_1',
        'customer.shipping_address.zip_code',
        'customer.shipping_address.city',
        'customer.shipping_address.country_iso_code',
        'customer.shipping_address.country',
        'customer.shipping_address.phone',
        'customer.billing_address.city',
        'order_lines.[].order_line_state_reason_code',
        'order_lines.[].shipped_date',
        'order_lines.[].received_date',
        'order_lines.[].refunds',
        'order_lines.[].cancelations',
      ]),
    })),
  )['orders'],
);
const orderIds = orders.map((o) => obj(o)['order_id']).filter((x): x is string => typeof x === 'string');
await probe(
  'shipments',
  ops.SHIPMENTS,
  { query: { limit: SAMPLE, ...(orderIds.length > 0 ? { order_id: orderIds.slice(0, 10) } : {}) } },
  (b) => ({
    fields: presence(arr(obj(b)['data']), [
      'status',
      'status_customer_debit',
      'shipped_date',
      'tracking.carrier_code',
      'tracking.carrier_name',
      'tracking.tracking_number',
      'tracking.tracking_url',
      'shipment_lines.[].quantity',
    ]),
    note: obj(b)['next_page_token'] === undefined ? 'no next_page_token' : 'next_page_token present',
  }),
);

// 3. Shops (operator).
if (conn.role === 'operator')
  await probe('shops', ops.SHOPS, { query: { paginate: true, max: SAMPLE } }, (b) => ({
    fields: presence(arr(obj(b)['shops']), [
      'shop_state',
      'date_created',
      'last_updated_date',
      'offers_count',
      'approval_rate',
      'grade',
      'premium',
      'channels',
    ]),
  }));

// 4. Catalog model and reference data.
await probe('attributes', ops.ATTRIBUTES, { query: { max_level: 1 } }, (b) => ({
  fields: presence(arr(obj(b)['attributes']), [
    'required',
    'requirement_level',
    'values_list',
    'type_parameters',
    'hierarchy_code',
    'variant',
    'label_translations',
  ]),
}));
await probe('hierarchies', ops.HIERARCHIES, { query: { max_level: 1 } }, (b) => ({
  fields: presence(arr(obj(b)['hierarchies']), ['code', 'label', 'level', 'parent_code']),
}));
const reference: Array<[string, Operation, string, string[]]> = [
  ['locales', ops.LOCALES, 'locales', ['code', 'label', 'platform_default']],
  ['shipping types', ops.SHIPPING_TYPES, 'shipping_types', ['code', 'label', 'mandatory_tracking']],
  ['carriers', ops.CARRIERS, 'carriers', ['code', 'label', 'standard_code', 'tracking_url']],
  ['reasons', ops.REASONS, 'reasons', ['code', 'label', 'type', 'shop_right']],
  ['offer states', ops.OFFER_STATES, 'offer_states', ['code', 'label', 'active']],
  ['channels', ops.CHANNELS, 'channels', ['code', 'label', 'description']],
  [
    'additional fields',
    ops.ADDITIONAL_FIELDS,
    'additional_fields',
    ['code', 'label', 'entity', 'type', 'required'],
  ],
];
for (const [check, op, key, paths] of reference)
  await probe(check, op, {}, (b) => ({
    fields: presence(arr(obj(b)[key]), paths),
    note: Array.isArray(obj(b)[key]) ? `top-level key "${key}" present` : `top-level key "${key}" missing`,
  }));

// 5. Imports.
const imports = arr(
  obj(
    await probe('product imports', ops.PRODUCT_IMPORTS, {}, (b) => ({
      fields: presence(arr(obj(b)['product_import_trackings']), [
        'import_id',
        'import_status',
        'has_error_report',
        'has_transformation_error_report',
        'transform_lines_read',
        'transform_lines_in_error',
        'reason_status',
      ]),
    })),
  )['product_import_trackings'],
).map(obj);
const withReport = imports.find(
  (i) => i['has_error_report'] === true || i['has_transformation_error_report'] === true,
);
const anyImport = withReport ?? imports[0];
if (anyImport !== undefined && typeof anyImport['import_id'] === 'number') {
  const id = anyImport['import_id'];
  await probe('product import status', ops.PRODUCT_IMPORT, { path: { import: id } }, (b) => ({
    fields: presence([b], ['import_status', 'has_error_report', 'integration_details', 'reason_status']),
  }));
  if (withReport !== undefined)
    await probe('product import error report (P44 path)', ops.PRODUCT_IMPORT_ERRORS, {
      path: { import: id },
    });
} else {
  results.push({
    check: 'product import status',
    op: 'P42',
    status: 'skipped',
    note: 'no product import found',
  });
}
const syncImports: Array<[string, string, Operation, Operation]> = [
  ['hierarchy', 'MB_LIVE_HIERARCHY_IMPORT_ID', ops.HIERARCHY_IMPORT, ops.HIERARCHY_IMPORT_ERRORS],
  ['attribute', 'MB_LIVE_ATTRIBUTE_IMPORT_ID', ops.ATTRIBUTE_IMPORT, ops.ATTRIBUTE_IMPORT_ERRORS],
  ['value list', 'MB_LIVE_VALUE_LIST_IMPORT_ID', ops.VALUE_LIST_IMPORT, ops.VALUE_LIST_IMPORT_ERRORS],
];
for (const [what, env, status, errors] of syncImports) {
  const id = setting(process.env, env);
  if (id === undefined || conn.role !== 'operator') {
    results.push({
      check: `${what} import`,
      op: status.code,
      status: 'skipped',
      note: `set ${env} (operator)`,
    });
    continue;
  }
  await probe(`${what} import status`, status, { path: { import: id } }, (b) => ({
    fields: presence([b], ['import_status', 'status', 'has_error_report', 'reason_status']),
  }));
  await probe(`${what} import error report`, errors, { path: { import: id } });
}

// Report: statuses, content types, header names and presence counts only.
const report = {
  ranAt: new Date().toISOString(),
  role: conn.role,
  auth: conn.auth.kind,
  results,
};
const dir = new URL('./results/', import.meta.url);
mkdirSync(dir, { recursive: true });
const file = new URL(`spike-${report.ranAt.replace(/[:.]/g, '-')}.json`, dir);
writeFileSync(file, `${JSON.stringify(report, null, 2)}\n`);
for (const r of results) {
  console.log(`${String(r.status).padEnd(13)} ${r.op.padEnd(5)} ${r.check}${r.note ? ` (${r.note})` : ''}`);
  for (const [f, v] of Object.entries(r.fields ?? {})) console.log(`${''.padEnd(20)}${f}: ${v}`);
  if (r.rateHeaders) console.log(`${''.padEnd(20)}rate headers: ${r.rateHeaders.join(', ')}`);
}
console.log(
  `\nSaved to spikes/instance/results/ (gitignored). Record conclusions in docs/RESEARCH.md in your own words.`,
);
