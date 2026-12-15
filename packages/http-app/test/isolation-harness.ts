// SPDX-License-Identifier: Apache-2.0
// The world of the isolation suite (P2-12): several workspaces on several instances, each with its own credential,
// several users with different grants, and an outbound fetch that tells every credential apart. Everything is invented
// (the marketplace is "Harbor Lane Market" of the core harness; the second instance is the same data with a marker).
import { credentialAad, hashToken, newToken, seal } from '@mirakl-bridge/auth';
import type { FetchLike } from '@mirakl-bridge/core';
import { newId } from '@mirakl-bridge/storage';
import type { Client } from '@modelcontextprotocol/client';
import {
  FAKE_ACCESS_TOKEN,
  FAKE_API_BASE,
  FAKE_CLIENT_ID,
  FAKE_CLIENT_SECRET,
  FAKE_OPERATOR_KEY,
  FAKE_SELLER_KEY,
  FAKE_TOKEN_URL,
  FakeMirakl,
  INVOICES,
  OFFER_IMPORTS,
  OFFERS,
  OFFERS_EXPORT_ROWS,
  ORDER_DOCUMENTS,
  ORDERS,
  PRICE_IMPORTS,
  PRODUCT_IMPORTS,
  RETURNS,
  SHIPMENTS,
  SHOP_DOCUMENTS,
  SHOP_PRIVATE_FIELDS,
  SHOPS,
  STOCK_IMPORTS,
  THREADS,
} from '../../core/test/harness/index.ts';
import { bootstrapOwner } from '../src/admin/index.ts';
import { FIXED_NOW, type Harness, harness, type Seeded } from './helpers.ts';

export const HOST_A = 'harbor-lane.mirakl.net';
export const HOST_B = 'bay-market.mirakl.net';
export const HOST_P = 'pass-market.mirakl.net';
export const KEY_A = 'mb-test-op-key-a-3f9e1c7a5b2d4c6f8a01';
export const SECRET_B = 'mb-test-client-secret-b-9c8b7a6d5e4f3a2b';
export const CLIENT_B = 'bay-market-client';
export const CLIENT_A2 = 'harbor-second-client';
export const SECRET_A2 = 'mb-test-client-secret-a2-1b2c3d4e5f6a7b8c';
export const KEY_P1 = 'mb-test-pass-key-one-4a5b6c7d8e9f0a1b';
export const KEY_P2 = 'mb-test-pass-key-two-0f9e8d7c6b5a4f3e';
/** Appended to every name-like upstream field by instance B's fake: a value that only B's data can carry. */
export const B_MARK = 'BAYMARKET-ONLY';

export interface UpstreamCall {
  readonly host: string;
  /** What the caller of the fake presented: the raw Authorization header (or, for a token exchange, the client id). */
  readonly authorization: string;
  readonly path: string;
  readonly query: string;
  readonly kind: 'api' | 'token';
}

export interface World {
  readonly h: Harness;
  /** Every outbound request with the credential it carried. */
  readonly calls: UpstreamCall[];
  readonly fakeA: FakeMirakl;
  readonly fakeB: FakeMirakl;
  readonly fakeP: FakeMirakl;
  readonly tokenExchanges: Map<string, number>;
  /** Credentials (as presented to Mirakl) whose API requests are answered 429 with a Retry-After. */
  readonly rateLimited: Set<string>;
  readonly ws: { A: Seeded; B: Seeded; S: Seeded; P: Seeded; A2: Seeded };
  /** Device tokens by name. */
  readonly tok: Record<
    'u1A' | 'u1P' | 'u2A' | 'u3B' | 'u3P' | 'u4S' | 'u1A2',
    { token: string; tokenId: string; userId: string; slug: string }
  >;
  readonly users: Record<'u1' | 'u2' | 'u3' | 'u4' | 'admin', string>;
  readonly adminToken: string;
  /** Opens an MCP client for a device token on a slug (the slug may differ from the token's own workspace). */
  open(
    token: string,
    slug: string,
    era: 'legacy' | 'modern',
    headers?: Record<string, string>,
  ): Promise<Client>;
  /** A fresh stored operator workspace on instance A with one user, one grant and one device token. */
  addWorkspace(
    options: ExtraWorkspace,
  ): Promise<{ token: string; tokenId: string; userId: string; slug: string }>;
  /** Calls made since `mark()` was last called, by host. */
  mark(): number;
  since(mark: number): UpstreamCall[];
}

export interface ExtraWorkspace {
  readonly slug: string;
  readonly groups?: readonly string[];
  readonly customerData: boolean;
  readonly grantCustomerData: boolean;
  readonly accounting: boolean;
  readonly grantAccounting: boolean;
  readonly shopIds?: readonly number[];
}

interface WorkspaceSeed {
  readonly slug: string;
  readonly role: 'operator' | 'seller';
  readonly mode?: 'stored' | 'pass-through';
  readonly auth?: { kind: 'bearer' | 'api-key' | 'oauth2'; secret: string; clientId?: string };
  readonly shopId?: number;
  readonly customerData: boolean;
  readonly accounting: boolean;
}

const ALL_GROUPS = [
  'core',
  'orders',
  'offers',
  'shops',
  'catalog',
  'imports',
  'diagnostics',
  'messages',
  'reports',
  'accounting',
];

export async function buildWorld(): Promise<World> {
  const calls: UpstreamCall[] = [];
  const tokenExchanges = new Map<string, number>();
  const rateLimited = new Set<string>();
  const fakeA = new FakeMirakl();
  const fakeB = new FakeMirakl({ poison: B_MARK });
  const fakeP = new FakeMirakl();

  // Maps what a caller presents to what the fake knows, and records it. Anything unknown passes through unchanged
  // (the fake then answers 401), so a credential used in the wrong place is visible as a failure.
  const known: Record<string, string> = {
    [`Bearer ${KEY_A}`]: `Bearer ${FAKE_OPERATOR_KEY}`,
    [`Bearer ${KEY_P1}`]: `Bearer ${FAKE_OPERATOR_KEY}`,
    [`Bearer ${KEY_P2}`]: `Bearer ${FAKE_OPERATOR_KEY}`,
    [`Bearer tok-${CLIENT_B}`]: `Bearer ${FAKE_ACCESS_TOKEN}`,
    [`Bearer tok-${CLIENT_A2}`]: `Bearer ${FAKE_ACCESS_TOKEN}`,
  };
  const fetch: FetchLike = async (input, init) => {
    const url = new URL(input);
    const headers = new Headers(init.headers);
    if (input === FAKE_TOKEN_URL) {
      const form = new URLSearchParams(typeof init.body === 'string' ? init.body : String(init.body ?? ''));
      const clientId = form.get('client_id') ?? '';
      tokenExchanges.set(clientId, (tokenExchanges.get(clientId) ?? 0) + 1);
      calls.push({ host: url.host, authorization: clientId, path: url.pathname, query: '', kind: 'token' });
      const secrets: Record<string, string> = { [CLIENT_B]: SECRET_B, [CLIENT_A2]: SECRET_A2 };
      if (form.get('client_secret') !== secrets[clientId])
        return new Response(JSON.stringify({ error: 'invalid_client' }), { status: 401 });
      return new Response(
        JSON.stringify({ access_token: `tok-${clientId}`, token_type: 'Bearer', expires_in: 3599 }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }
    const presented = headers.get('authorization') ?? '';
    calls.push({
      host: url.host,
      authorization: presented,
      path: url.pathname,
      query: url.search,
      kind: 'api',
    });
    if (rateLimited.has(presented))
      return new Response('slow down', { status: 429, headers: { 'retry-after': '60' } });
    headers.set('authorization', known[presented] ?? presented);
    const fake = url.host === HOST_B ? fakeB : url.host === HOST_P ? fakeP : fakeA;
    // Every instance is served by a fake at the one address the fake knows.
    const forwarded = input.replace(`https://${url.host}/`, `https://${HOST_A}/`);
    return fake.fetch(forwarded, { ...init, headers });
  };

  const h = await harness({
    fetch,
    config: {
      passThrough: true,
      // The concurrency tests fire hundreds of calls at once beside a full parallel test run: a time limit sized for
      // one request makes them flaky. The time limit itself is tested in security.test.ts.
      requestTimeoutMs: 60_000,
      // Refusals are audited only up to this many a minute per address; the suite makes many.
      rateLimits: {
        perUserPerMinute: 100_000,
        perDevicePerMinute: 100_000,
        perAdminPerMinute: 100_000,
        authFailuresPerMinute: 100_000,
      },
    },
  });
  const { storage, deps } = h;
  const now = FIXED_NOW;

  const instances = {
    A: await storage.instances.byName('harbor'),
    B: await storage.instances.create({ name: 'bay-market', apiBase: `https://${HOST_B}/api` }, now),
    P: await storage.instances.create({ name: 'pass-market', apiBase: `https://${HOST_P}/api` }, now),
  };
  if (instances.A === undefined) throw new Error('harness instance missing');
  const instanceA = instances.A;

  const mkWorkspace = async (o: WorkspaceSeed, instanceId: string): Promise<Seeded> => {
    let credentialId: string | undefined;
    if ((o.mode ?? 'stored') === 'stored' && o.auth !== undefined) {
      credentialId = newId('crd');
      await storage.credentials.create(
        {
          id: credentialId,
          instanceId,
          name: `cred-${o.slug}`,
          role: o.role,
          authKind: o.auth.kind,
          ...(o.auth.clientId === undefined ? {} : { clientId: o.auth.clientId }),
          sealed: await seal(
            deps.keyring,
            o.auth.secret,
            credentialAad({ id: credentialId, instanceId, role: o.role }),
          ),
          hint: '…',
          ...(o.shopId === undefined ? {} : { shopId: o.shopId }),
        },
        now,
      );
    }
    const workspace = await storage.workspaces.create(
      {
        slug: o.slug,
        name: o.slug,
        mode: o.mode ?? 'stored',
        instanceId,
        ...(credentialId === undefined ? {} : { credentialId }),
        role: o.role,
        groups: ALL_GROUPS,
        customerData: o.customerData,
        accounting: o.accounting,
      },
      now,
    );
    return {
      token: '',
      tokenId: '',
      userId: '',
      workspace,
      slug: o.slug,
      grantId: '',
    };
  };

  const A = await mkWorkspace(
    {
      slug: 'ws-alpha',
      role: 'operator',
      auth: { kind: 'bearer', secret: KEY_A },
      customerData: true,
      accounting: true,
    },
    instanceA.id,
  );
  const A2 = await mkWorkspace(
    {
      slug: 'ws-alpha-two',
      role: 'operator',
      auth: { kind: 'oauth2', secret: SECRET_A2, clientId: CLIENT_A2 },
      customerData: true,
      accounting: true,
    },
    instanceA.id,
  );
  const B = await mkWorkspace(
    {
      slug: 'ws-bravo',
      role: 'operator',
      auth: { kind: 'oauth2', secret: SECRET_B, clientId: CLIENT_B },
      customerData: true,
      accounting: true,
    },
    instances.B.id,
  );
  const S = await mkWorkspace(
    {
      slug: 'ws-seller',
      role: 'seller',
      auth: { kind: 'api-key', secret: FAKE_SELLER_KEY },
      shopId: 2001,
      customerData: true,
      accounting: true,
    },
    instanceA.id,
  );
  const P = await mkWorkspace(
    { slug: 'ws-pass', role: 'operator', mode: 'pass-through', customerData: true, accounting: true },
    instances.P.id,
  );

  const mkUser = async (name: string) =>
    storage.users.create({ name, email: `${name.toLowerCase()}@example.test`, role: 'member' }, now);
  const [u1, u2, u3, u4] = [
    await mkUser('Uone'),
    await mkUser('Utwo'),
    await mkUser('Uthree'),
    await mkUser('Ufour'),
  ];

  const grant = async (
    ws: Seeded,
    userId: string,
    extra: { shopIds?: readonly number[]; groups?: readonly string[] } = {},
  ) =>
    storage.grants.create(
      {
        workspaceId: ws.workspace.id,
        userId,
        groups: extra.groups ?? ALL_GROUPS,
        customerData: true,
        accounting: true,
        ...(extra.shopIds === undefined ? {} : { shopIds: extra.shopIds }),
      },
      now,
    );
  const device = async (userId: string, ws: Seeded) => {
    const token = newToken('device');
    const record = await storage.tokens.create(
      {
        kind: 'device',
        userId,
        workspaceId: ws.workspace.id,
        name: 'laptop',
        hash: await hashToken(token),
        expiresAt: now + 90 * 86_400_000,
      },
      now,
    );
    return { token, tokenId: record.id, userId, slug: ws.slug };
  };

  await grant(A, u1.id);
  await grant(A, u2.id, { shopIds: [2001] });
  await grant(A2, u1.id);
  await grant(B, u3.id);
  await grant(S, u4.id);
  await grant(P, u1.id);
  await grant(P, u3.id);

  const tok = {
    u1A: await device(u1.id, A),
    u1P: await device(u1.id, P),
    u2A: await device(u2.id, A),
    u3B: await device(u3.id, B),
    u3P: await device(u3.id, P),
    u4S: await device(u4.id, S),
    u1A2: await device(u1.id, A2),
  };
  const boot = await bootstrapOwner(storage, { name: 'Oona Owner', email: 'oona@example.test' }, now);

  // The data of the fake marketplace is dated December 2026: put the clock there (tokens last 90 days).
  h.clock.advance(Date.UTC(2026, 11, 14, 12, 0, 0) - FIXED_NOW);

  let marker = 0;
  let extra = 0;
  return {
    async addWorkspace(o) {
      extra++;
      const ws = await mkWorkspace(
        {
          slug: o.slug,
          role: 'operator',
          auth: { kind: 'bearer', secret: KEY_A },
          customerData: o.customerData,
          accounting: o.accounting,
        },
        instanceA.id,
      );
      const user = await mkUser(`Extra${extra}`);
      await storage.grants.create(
        {
          workspaceId: ws.workspace.id,
          userId: user.id,
          groups: o.groups ?? ALL_GROUPS,
          customerData: o.grantCustomerData,
          accounting: o.grantAccounting,
          ...(o.shopIds === undefined ? {} : { shopIds: o.shopIds }),
        },
        now,
      );
      return device(user.id, ws);
    },
    h,
    calls,
    fakeA,
    fakeB,
    fakeP,
    tokenExchanges,
    rateLimited,
    ws: { A, B, S, P, A2 },
    tok,
    users: { u1: u1.id, u2: u2.id, u3: u3.id, u4: u4.id, admin: boot.user.id },
    adminToken: boot.token,
    open: (token, slug, era, headers) => h.connect({ token, slug } as Seeded, era, headers),
    mark: () => {
      marker = calls.length;
      return marker;
    },
    since: (m) => calls.slice(m),
  };
}

export { FAKE_API_BASE, FAKE_CLIENT_ID, FAKE_CLIENT_SECRET };

// ---------------------------------------------------------------------------------------------------------------------
// What must never reach a caller who is not granted a shop: every identifying value of the other shops' records.

type Json = unknown;
const DATE = /^\d{4}-\d{2}-\d{2}/;
const ENUM = /^[A-Z0-9_]+$/;

function walk(value: Json, key: string, visit: (key: string, value: string | number) => void): void {
  if (typeof value === 'string' || typeof value === 'number') visit(key, value);
  else if (Array.isArray(value)) for (const v of value) walk(v, key, visit);
  else if (value !== null && typeof value === 'object')
    for (const [k, v] of Object.entries(value)) walk(v, k, visit);
}

export interface Tokens {
  readonly text: ReadonlySet<string>;
  readonly numbers: ReadonlySet<number>;
}

function gather(records: readonly Json[]): Tokens {
  const text = new Set<string>();
  const numbers = new Set<number>();
  for (const r of records)
    walk(r, '', (key, v) => {
      if (typeof v === 'string') {
        if (v.length >= 6 && !DATE.test(v) && !ENUM.test(v)) text.add(v);
      } else if (/id$/i.test(key) && Number.isInteger(v) && v >= 1000) numbers.add(v);
    });
  return { text, numbers };
}

const shopOf = (r: Json): number | undefined => (r as { shop_id?: number }).shop_id;
const orderShop = new Map(ORDERS.map((o) => [String(o['order_id']), Number(o['shop_id'])]));

/** The records of the marketplace by owning shop (shipments and order documents through their order). */
function recordsOf(pick: (shop: number | undefined) => boolean): Json[] {
  const direct: readonly (readonly Json[])[] = [
    ORDERS,
    OFFERS,
    THREADS,
    PRODUCT_IMPORTS,
    OFFER_IMPORTS,
    PRICE_IMPORTS,
    STOCK_IMPORTS,
    RETURNS,
    SHOP_DOCUMENTS,
    INVOICES,
    SHOPS,
  ];
  const out: Json[] = [];
  for (const set of direct) for (const r of set) if (pick(shopOf(r))) out.push(r);
  for (const r of [...SHIPMENTS, ...ORDER_DOCUMENTS])
    if (pick(orderShop.get(String((r as { order_id?: string }).order_id)))) out.push(r);
  for (const row of OFFERS_EXPORT_ROWS) {
    const cols = row.line.split(';');
    if (pick(Number(cols[3]))) out.push(cols);
  }
  return out;
}

/** Values found only in records of shops outside `own`, plus the private shop fields nobody may see. */
export function foreignTokens(own: readonly number[]): Tokens {
  const foreign = gather(recordsOf((shop) => shop !== undefined && !own.includes(shop)));
  const owned = gather(recordsOf((shop) => shop !== undefined && own.includes(shop)));
  const text = new Set([...foreign.text].filter((t) => !owned.text.has(t) && !PUBLIC.has(t)));
  const numbers = new Set([...foreign.numbers].filter((n) => !owned.numbers.has(n)));
  return { text, numbers };
}

/** Bank, billing and contact details of the shop APIs: no caller ever sees them. */
export function privateShopTokens(): Tokens {
  return gather([SHOP_PRIVATE_FIELDS]);
}

/** Text of the invented marketplace that is public to every caller (its own name, generic report wording). */
const PUBLIC = new Set([
  'Harbor Lane Market',
  'Lines in error',
  'Some lines were rejected',
  'All lines were rejected',
  '149.00',
]);

const squash = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]/g, '');

/**
 * The tokens found in `haystack`. `supplied` values (what the caller typed in its own arguments) are removed first:
 * a refusal may repeat what it was given, which tells the caller nothing new.
 */
export function findTokens(haystack: string, tokens: Tokens, supplied: readonly string[] = []): string[] {
  let text = haystack;
  for (const s of [...supplied].sort((a, b) => b.length - a.length))
    if (s.length > 0) text = text.split(s).join(' ');
  const squashed = squash(text);
  const found: string[] = [];
  for (const t of tokens.text) {
    // The squashed form (letters and digits only) catches a value re-spelled by escaping; short ones would match
    // by chance inside the random ids of an answer.
    const flat = squash(t);
    if (text.includes(t) || (flat.length >= 9 && squashed.includes(flat))) found.push(t);
  }
  for (const n of tokens.numbers) if (new RegExp(`(?<![\\w.])${n}(?!\\w)`).test(text)) found.push(String(n));
  return found;
}

/** Every string and number of an arguments object, as text. */
export function suppliedValues(args: unknown): string[] {
  const out: string[] = [];
  walk(args, '', (_k, v) => out.push(String(v)));
  return out;
}

/** Personal data of the customers of the invented marketplace: names, addresses, e-mail and phone numbers. */
export function customerTokens(): Tokens {
  const records: Json[] = [];
  for (const o of ORDERS) records.push(o['customer'], o['customer_notification_email']);
  const all = gather(records);
  // Ids such as C-501 are short and shared with non-personal text; keep names, addresses, e-mails and phones.
  return { text: new Set([...all.text].filter((t) => t.length >= 6)), numbers: new Set() };
}
