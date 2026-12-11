// SPDX-License-Identifier: Apache-2.0
// The instance spike (docs/tasks/phase-0/P0-02-spike-instance.md): read-only checks of the facts docs/RESEARCH.md marks
// to-verify, against an instance you may read.
//
//   MB_LIVE_URL=… MB_LIVE_TOKEN=… node spikes/instance/run.ts
//   (or MB_LIVE_API_KEY, or MB_LIVE_OAUTH_CLIENT_ID + MB_LIVE_OAUTH_CLIENT_SECRET [+ MB_LIVE_OAUTH_TOKEN_URL];
//    MB_LIVE_ROLE, MB_LIVE_SHOP_ID; MB_LIVE_HIERARCHY_IMPORT_ID, MB_LIVE_ATTRIBUTE_IMPORT_ID,
//    MB_LIVE_VALUE_LIST_IMPORT_ID for the operator synchronisation imports; MB_LIVE_PRODUCT_IMPORT_ID for a product
//    import that has an error report; MB_LIVE_SELLER_API_KEY, a shop API key, for the 403 check)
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
  isMbError,
  KNOWN_TOKEN_URLS,
  type Operation,
  operations as ops,
  type QueryValue,
  type Role,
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

/** An error body's shape: its key names, and the key names of its first `errors[]` item. Never values. */
function errorShape(body: unknown): string {
  if (body === undefined) return 'no JSON body';
  const names = (v: unknown) =>
    Object.keys(obj(v))
      .filter((k) => /^[A-Za-z_]{1,30}$/.test(k))
      .sort()
      .slice(0, 12)
      .join(', ');
  const first = arr(obj(body)['errors'])[0];
  return `error body keys: ${names(body) || '(none)'}${first === undefined ? '' : `; errors[] item keys: ${names(first)}`}`;
}

async function probe(
  check: string,
  op: Operation,
  input: { path?: Record<string, string | number>; query?: Record<string, QueryValue> },
  read?: (body: unknown) => Pick<Probe, 'fields' | 'note'>,
  /** Sends this Authorization value instead of the connection's (error checks). */
  authHeader?: string,
  /** Builds the URL for this role instead of the connection's (seller checks with an operator connection). */
  role: Role = conn.role,
): Promise<unknown> {
  let url: string;
  try {
    url = buildUrl(conn.apiBase, op, role, input);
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
        Authorization: authHeader ?? (await authorization(ctx, conn)),
        'User-Agent': USER_AGENT,
      },
    });
  } catch (error) {
    const refused = error instanceof Error && error.message.startsWith('live:');
    results.push({
      check,
      op: op.code,
      status: refused ? 'refused' : 'network-error',
      ...(isMbError(error) ? { note: error.code } : {}),
    });
    return undefined;
  }
  const rateHeaders = [...res.headers.keys()].filter((h) => /rate|retry|limit|quota/i.test(h));
  const contentType = (res.headers.get('content-type') ?? '').split(';')[0]?.trim() ?? '';
  let body: unknown;
  if ((op.response !== 'text' || !res.ok) && contentType.includes('json'))
    body = await res.json().catch(() => undefined);
  else await res.body?.cancel();
  const extra = res.ok && read !== undefined ? read(body) : res.ok ? {} : { note: errorShape(body) };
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

// 0. OAuth: the token exchange on its own, so a refused client is not mistaken for a network problem. Reports the
// token server's HTTP status, our error code, the standard OAuth error code (RFC 6749 values only, never free text)
// and the token host (Mirakl's, never the instance's).
const OAUTH_ERRORS = [
  'invalid_request',
  'invalid_client',
  'invalid_grant',
  'unauthorized_client',
  'unsupported_grant_type',
  'invalid_scope',
  'access_denied',
];

/**
 * Asks again, only to read the standard `error` code the token server gives. `basic` sends the client id and
 * secret in an HTTP Basic header (RFC 6749 client_secret_basic) instead of the form body, to tell a wrong credential
 * from a server that only accepts the other method. Returns 'ok' when that request is accepted.
 */
async function oauthErrorCode(basic = false): Promise<string | undefined> {
  if (conn.auth.kind !== 'oauth2') return undefined;
  const { clientId, clientSecret } = conn.auth;
  const form: Record<string, string> = basic
    ? { grant_type: 'client_credentials' }
    : { grant_type: 'client_credentials', client_id: clientId, client_secret: clientSecret.reveal() };
  const enc = (v: string) => encodeURIComponent(v).replace(/%20/g, '+');
  try {
    const res = await fetchFn(conn.auth.tokenUrl, {
      method: 'POST',
      redirect: 'manual',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
        ...(basic
          ? { Authorization: `Basic ${btoa(`${enc(clientId)}:${enc(clientSecret.reveal())}`)}` }
          : {}),
      },
      body: new URLSearchParams(form).toString(),
    });
    if (res.ok) {
      await res.body?.cancel();
      return 'ok';
    }
    const code = obj(await res.json().catch(() => undefined))['error'];
    return typeof code === 'string' && OAUTH_ERRORS.includes(code) ? code : `HTTP ${res.status}`;
  } catch {
    return undefined;
  }
}

/** The token response's shape, never its values: token type, lifetime rounded to minutes, refresh token present. */
async function tokenShape(): Promise<string> {
  if (conn.auth.kind !== 'oauth2') return '';
  try {
    const res = await fetchFn(conn.auth.tokenUrl, {
      method: 'POST',
      redirect: 'manual',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: new URLSearchParams({
        grant_type: 'client_credentials',
        client_id: conn.auth.clientId,
        client_secret: conn.auth.clientSecret.reveal(),
      }).toString(),
    });
    const body = obj(await res.json().catch(() => undefined));
    const type =
      typeof body['token_type'] === 'string' ? (body['token_type'] as string).slice(0, 10) : 'absent';
    const expires = body['expires_in'];
    const lifetime =
      typeof expires === 'number' ? `about ${Math.round(expires / 60)} min` : 'absent (no expiry)';
    return `token_type ${type}; expires_in ${lifetime}; refresh_token ${body['refresh_token'] === undefined ? 'absent' : 'present'}`;
  } catch {
    return 'token response not readable';
  }
}

if (conn.auth.kind === 'oauth2') {
  const tokenHost = new URL(conn.auth.tokenUrl).host;
  try {
    await authorization(ctx, conn);
    results.push({
      check: `oauth token exchange (${tokenHost})`,
      op: 'auth',
      status: 200,
      note: await tokenShape(),
    });
  } catch (error) {
    const status = isMbError(error) ? error.details?.['status'] : undefined;
    const oauthError = typeof status === 'number' ? await oauthErrorCode() : undefined;
    const basic = oauthError === 'invalid_client' ? await oauthErrorCode(true) : undefined;
    const otherHosts = KNOWN_TOKEN_URLS.map((u) => new URL(u).host).filter((h) => h !== tokenHost);
    results.push({
      check: `oauth token exchange (${tokenHost})`,
      op: 'auth',
      status: typeof status === 'number' ? status : 'network-error',
      note: [
        isMbError(error) ? error.code : 'error',
        ...(oauthError === undefined ? [] : [`oauth error: ${oauthError}`]),
        ...(basic === undefined
          ? []
          : [
              basic === 'ok'
                ? 'ACCEPTED with the credentials in a Basic header: the server wants client_secret_basic'
                : `with a Basic header: ${basic}`,
            ]),
        `if the credentials are right, the client may belong to another environment: set MB_LIVE_OAUTH_TOKEN_URL to https://<host>/oauth/token with <host> one of ${otherHosts.join(', ')}`,
      ].join('; '),
    });
    report();
    process.exit(1);
  }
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
const chosenImport = setting(process.env, 'MB_LIVE_PRODUCT_IMPORT_ID');
const listed = imports.find(
  (i) => i['has_error_report'] === true || i['has_transformation_error_report'] === true,
);
const importId = chosenImport ?? (listed ?? imports[0])?.['import_id'];
if (typeof importId === 'number' || typeof importId === 'string') {
  // The status says which reports exist: P44 (lines not integrated) and P47 (source file not readable). Their
  // true/false values are reported; nothing else from the status is.
  const flag = (v: unknown) => (v === true ? 'true' : v === false ? 'false' : 'absent');
  const status = obj(
    await probe('product import status', ops.PRODUCT_IMPORT, { path: { import: importId } }, (b) => ({
      fields: presence([b], ['import_status', 'has_error_report', 'integration_details', 'reason_status']),
      note: `has_error_report ${flag(obj(b)['has_error_report'])}; has_transformation_error_report ${flag(obj(b)['has_transformation_error_report'])}`,
    })),
  );
  const reports: Array<[string, Operation, string]> = [
    ['product import error report (P44)', ops.PRODUCT_IMPORT_ERRORS, 'has_error_report'],
    [
      'product import transformation report (P47)',
      ops.PRODUCT_IMPORT_TRANSFORMATION_ERRORS,
      'has_transformation_error_report',
    ],
  ];
  for (const [check, op, key] of reports) {
    if (status[key] === true) await probe(check, op, { path: { import: importId } });
    else
      results.push({
        check,
        op: op.code,
        status: 'skipped',
        note:
          chosenImport === undefined
            ? `none of the ${imports.length} recent imports has one; set MB_LIVE_PRODUCT_IMPORT_ID`
            : `the status says this import has none (${key} ${flag(status[key])})`,
      });
  }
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

// 6. Error answers: their HTTP status and the key names of their bodies.
const NO_SUCH_ID = 2147483647;
await probe(
  'rejected credential',
  ops.VERSION,
  {},
  undefined,
  'Bearer mirakl-bridge-spike-deliberately-invalid-token',
);
await probe('unknown product import', ops.PRODUCT_IMPORT, { path: { import: NO_SUCH_ID } });
await probe('unknown offer', ops.OFFER, { path: { offer: NO_SUCH_ID } });
const sellerKey = setting(process.env, 'MB_LIVE_SELLER_API_KEY');
if (sellerKey === undefined || conn.role !== 'operator') {
  results.push({
    check: 'operator-only API with a seller key',
    op: ops.SHOPS.code,
    status: 'skipped',
    note: 'set MB_LIVE_SELLER_API_KEY (a shop API key) with an operator credential',
  });
} else {
  await probe('seller key on a seller API', ops.ACCOUNT, {}, undefined, sellerKey, 'seller');
  await probe('operator-only API with a seller key', ops.SHOPS, { query: { max: 1 } }, undefined, sellerKey);
}
results.push({
  check: 'rate limit (429)',
  op: '-',
  status: 'skipped',
  note: 'not provoked on purpose: it would load an instance we do not own',
});

report();

// Report: statuses, content types, header names and presence counts only.
function report(): void {
  const summary = {
    ranAt: new Date().toISOString(),
    role: conn.role,
    auth: conn.auth.kind,
    results,
  };
  const dir = new URL('./results/', import.meta.url);
  mkdirSync(dir, { recursive: true });
  const file = new URL(`spike-${summary.ranAt.replace(/[:.]/g, '-')}.json`, dir);
  writeFileSync(file, `${JSON.stringify(summary, null, 2)}\n`);
  for (const r of results) {
    console.log(`${String(r.status).padEnd(13)} ${r.op.padEnd(5)} ${r.check}${r.note ? ` (${r.note})` : ''}`);
    for (const [f, v] of Object.entries(r.fields ?? {})) console.log(`${''.padEnd(20)}${f}: ${v}`);
    if (r.rateHeaders) console.log(`${''.padEnd(20)}rate headers: ${r.rateHeaders.join(', ')}`);
  }
  console.log(
    `\nSaved to spikes/instance/results/ (gitignored). Record conclusions in docs/RESEARCH.md in your own words.`,
  );
}
