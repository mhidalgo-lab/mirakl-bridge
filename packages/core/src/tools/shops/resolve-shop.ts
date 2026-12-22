// SPDX-License-Identifier: Apache-2.0
// Shop name to shop id (P6-10). Reads the shop list (S20, operator only), keeps id and name pairs per credential for
// the cache lifetime, and matches case- and accent-insensitively: exact, then prefix, then contains, then a small
// token-overlap score. One match gives its id; several are never guessed between: the candidates go back to the
// caller. Shop names are upstream text: they only ever appear inside an envelope (shapeResult), never in a message.
import type { ToolContext } from '../../context.ts';
import { ErrorCode, MbError } from '../../errors.ts';
import { credentialDigest } from '../../mirakl/auth.ts';
import { callMirakl } from '../../mirakl/client.ts';
import type { Connection } from '../../mirakl/connection.ts';
import { arr, num, obj, str } from '../../mirakl/normalize.ts';
import { SHOPS } from '../../mirakl/operations.ts';
import { shapeResult } from '../../output/result.ts';
import { bindingHash } from '../../paging.ts';
import { noteCacheHit, shopNamesKey } from '../../query-cache.ts';
import type { ToolOutput } from '../../tool.ts';
import { MAX_FILTER_SHOPS, mayRead, narrowShops, narrowSingleShop, shopAllowlist, where } from '../common.ts';

const PAGE_SIZE = 100;
/** Pages of the shop list read at most: 200 shops. Cold-cache resolution therefore costs at most this many requests. */
export const SHOP_PAGE_CAP = 2;
/** What resolving a shop name adds to a tool's declared cost (ADR-0009). */
export const SHOP_RESOLVE_COST: number = SHOP_PAGE_CAP;

export interface ShopName {
  readonly shop_id: number;
  readonly shop_name: string;
}

interface ShopList {
  readonly shops: readonly ShopName[];
  /** The list had more shops than the pages read. */
  readonly truncated: boolean;
  /** When the list was read, so that a later call can report its age (ADR-0025). */
  readonly readAt?: number;
}

/** Lowercase, accents removed, punctuation and runs of spaces collapsed to one space. */
export function normalizeName(s: string): string {
  return s
    .normalize('NFD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

const tokens = (s: string): string[] => s.split(' ').filter((t) => t !== '');

/** Share of the query's tokens found in the name, as a token or as the start of one (3+ letters). */
function overlap(query: string, name: string): number {
  const q = tokens(query);
  const n = tokens(name);
  if (q.length === 0) return 0;
  const hit = q.filter((t) => n.some((u) => u === t || (t.length >= 3 && u.startsWith(t)))).length;
  return hit / q.length;
}

export type MatchTier = 'exact' | 'prefix' | 'contains' | 'fuzzy';

/** The shops whose name matches best, by the first tier that matches anything, and which tier that was. */
export function matchShopsTier(
  shops: readonly ShopName[],
  name: string,
): { hits: ShopName[]; tier: MatchTier } {
  const q = normalizeName(name);
  if (q === '') return { hits: [], tier: 'exact' };
  const named = shops.map((s) => ({ s, n: normalizeName(s.shop_name) }));
  const tiers: Array<[MatchTier, (n: string) => boolean]> = [
    ['exact', (n) => n === q],
    ['prefix', (n) => n.startsWith(q)],
    ['contains', (n) => n.includes(q)],
  ];
  for (const [tier, test] of tiers) {
    const hits = named.filter((x) => test(x.n));
    if (hits.length > 0) return { hits: hits.map((x) => x.s), tier };
  }
  const scored = named.map((x) => ({ s: x.s, score: overlap(q, x.n) })).filter((x) => x.score >= 0.5);
  const best = Math.max(0, ...scored.map((x) => x.score));
  return { hits: scored.filter((x) => x.score === best).map((x) => x.s), tier: 'fuzzy' };
}

/** The shops whose name matches best, by the first tier that matches anything. */
export function matchShops(shops: readonly ShopName[], name: string): ShopName[] {
  return matchShopsTier(shops, name).hits;
}

/** The shop ids a grant's allowlist can be read by in one request; undefined without an allowlist or when it is longer. */
function allowlistToRead(conn: Connection): number[] | undefined {
  const allowed = shopAllowlist(conn);
  return allowed !== undefined && allowed.length > 0 && allowed.length <= MAX_FILTER_SHOPS
    ? [...allowed].sort((a, b) => a - b)
    : undefined;
}

/**
 * Where the shop names of a connection are cached: per credential and its secret (a replaced key never reads what the
 * old one was answered, ADR-0025), and for a short allowlist also per allowlist (those are read by id, so the list
 * holds only the granted shops). Argument completion reads the same keys.
 */
export async function shopNamesCacheKeys(conn: Connection): Promise<readonly string[]> {
  const digest = await credentialDigest(conn, ['shop-names', conn.role, conn.apiBase]);
  const base = `${shopNamesKey(conn.credentialId)}|${digest}`;
  const ids = allowlistToRead(conn);
  return ids === undefined ? [base] : [`${base}|${bindingHash(ids)}`, base];
}

/** A shop name list is never older than this, counted from when Mirakl gave its oldest page. */
const NAMES_MAX_AGE_MS = 10 * 60_000;

function keepNames(ctx: ToolContext, key: string, list: ShopList & { readonly readAt: number }): ShopList {
  ctx.services.metadataCache.set(key, list, NAMES_MAX_AGE_MS - (ctx.clock.now() - list.readAt));
  return list;
}

async function readShops(ctx: ToolContext, conn: Connection): Promise<ShopList> {
  const ids = allowlistToRead(conn);
  const [key] = (await shopNamesCacheKeys(conn)) as [string];
  const hit = ctx.services.metadataCache.get(key) as ShopList | undefined;
  if (hit !== undefined) {
    if (ctx.cacheUse !== undefined && hit.readAt !== undefined) noteCacheHit(ctx.cacheUse, hit.readAt);
    return hit;
  }
  if (ids !== undefined) {
    // A short allowlist is read by id (one request), not searched for in the head of the whole marketplace.
    const { data, cachedAt } = await callMirakl(ctx, conn, SHOPS, {
      query: { shop_ids: ids, paginate: true, max: PAGE_SIZE, offset: 0 },
    });
    const shops: ShopName[] = [];
    for (const r of arr(obj(data)['shops'])) {
      const id = num(obj(r)['shop_id']);
      const name = str(obj(r)['shop_name']);
      if (id !== undefined && name !== undefined) shops.push({ shop_id: id, shop_name: name });
    }
    return keepNames(ctx, key, { shops, truncated: false, readAt: cachedAt ?? ctx.clock.now() });
  }
  const shops: ShopName[] = [];
  let truncated = false;
  let readAt = ctx.clock.now();
  for (let page = 0; page < SHOP_PAGE_CAP; page++) {
    const { data, cachedAt } = await callMirakl(ctx, conn, SHOPS, {
      query: { paginate: true, max: PAGE_SIZE, offset: page * PAGE_SIZE },
    });
    readAt = Math.min(readAt, cachedAt ?? readAt);
    const body = obj(data);
    const rows = arr(body['shops']);
    for (const r of rows) {
      const id = num(obj(r)['shop_id']);
      const name = str(obj(r)['shop_name']);
      if (id !== undefined && name !== undefined) shops.push({ shop_id: id, shop_name: name });
    }
    const total = num(body['total_count']);
    const done = total !== undefined ? (page + 1) * PAGE_SIZE >= total : rows.length < PAGE_SIZE;
    if (rows.length === 0 || done) break;
    if (page === SHOP_PAGE_CAP - 1) truncated = true;
  }
  return keepNames(ctx, key, { shops, truncated, readAt });
}

export type ShopFilter =
  | {
      readonly kind: 'ids';
      readonly ids: number[] | undefined;
      /** Our own notes about how a name was resolved (no shop names): the tool adds them to its notes. */
      readonly notes: readonly string[];
    }
  | { readonly kind: 'ambiguous'; readonly output: ToolOutput<Record<string, unknown>> };

/**
 * The shop ids a call filters by: the ids it was given, or the one shop its `shop_name` names. Refuses both together.
 * Several shops matching the name come back as a normal result (`kind: 'ambiguous'`) for the tool to return as is.
 * Seller refusal is the caller's `operatorOnly(conn, args, [..., 'shop_name'])`, run first. Resolving a name reads
 * the shop list, so it needs `list_shops` among the caller's tools; without it the caller must pass shop ids.
 */
export async function resolveShopFilter(
  ctx: ToolContext,
  conn: Connection,
  args: { shop_name?: string | undefined },
  given: { shop_id?: number | undefined; shop_ids?: number[] | undefined },
  format?: 'auto' | 'table' | 'csv' | 'json',
  scope: 'many' | 'one' = 'many',
): Promise<ShopFilter> {
  const ids = given.shop_ids ?? (given.shop_id === undefined ? undefined : [given.shop_id]);
  const narrow = (list: number[] | undefined): number[] | undefined => {
    if (scope === 'many') return narrowShops(conn, list);
    const one = narrowSingleShop(conn, list?.[0]);
    return one === undefined ? undefined : [one];
  };
  if (args.shop_name === undefined) return { kind: 'ids', ids: narrow(ids), notes: [] };
  if (ids !== undefined)
    throw new MbError(ErrorCode.InputInvalid, 'Give shop_name or the shop id, not both.', {
      hint: 'Use shop_name alone, or the id alone (list_shops shows both).',
    });
  if (!mayRead(ctx, 'list_shops'))
    throw new MbError(
      ErrorCode.ToolDisabled,
      'shop_name needs the list_shops tool, which this caller does not hold.',
      {
        hint: 'Pass the shop id instead of shop_name.',
      },
    );
  const read = await readShops(ctx, conn);
  const granted = shopAllowlist(conn);
  const list: ShopList =
    granted === undefined ? read : { ...read, shops: read.shops.filter((s) => granted.includes(s.shop_id)) };
  const { hits, tier } = matchShopsTier(list.shops, args.shop_name);
  const [first] = hits;
  if (first === undefined)
    throw new MbError(ErrorCode.NotFound, `No shop on ${where(conn)} matches the name given.`, {
      hint: `Check the spelling or find the shop with list_shops.${list.truncated ? ` Only the first ${SHOP_PAGE_CAP * PAGE_SIZE} shops were searched.` : ''}`,
    });
  if (hits.length === 1) {
    const notes: string[] = [];
    if (tier !== 'exact')
      notes.push(
        'shop_name matched only part of a shop name (not an exact match): check it is the shop you mean, or use the shop id (list_shops shows both).',
      );
    if (list.truncated)
      notes.push(
        `shop_name was looked up in the first ${SHOP_PAGE_CAP * PAGE_SIZE} shops only; another shop with a similar name may exist. Use the shop id to be sure.`,
      );
    return { kind: 'ids', ids: narrow([first.shop_id]), notes };
  }
  const rows = hits.slice(0, 20).map((s) => ({ shop_id: s.shop_id, shop_name: s.shop_name }));
  return {
    kind: 'ambiguous',
    output: shapeResult(ctx, {
      summary: `${hits.length} shops on ${where(conn)} match the name given; none was used. Repeat the call with the id of the one you mean.`,
      notes: [
        ...(hits.length > rows.length ? [`Showing ${rows.length} of ${hits.length} candidates.`] : []),
        ...(list.truncated ? [`Only the first ${SHOP_PAGE_CAP * PAGE_SIZE} shops were searched.`] : []),
      ],
      format: format ?? 'auto',
      blocks: [{ source: 'candidate shops', rows, columns: ['shop_id', 'shop_name'] }],
      structured: { connection: conn.name, ambiguous: true, items: rows },
      meta: { rows: rows.length },
    }),
  };
}
