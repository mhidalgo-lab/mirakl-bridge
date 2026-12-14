// SPDX-License-Identifier: Apache-2.0
// Shop name to shop id (P6-10). Reads the shop list (S20, operator only), keeps id and name pairs per credential for
// the cache lifetime, and matches case- and accent-insensitively: exact, then prefix, then contains, then a small
// token-overlap score. One match gives its id; several are never guessed between: the candidates go back to the
// caller. Shop names are upstream text: they only ever appear inside an envelope (shapeResult), never in a message.
import type { ToolContext } from '../../context.ts';
import { ErrorCode, MbError } from '../../errors.ts';
import { callMirakl } from '../../mirakl/client.ts';
import type { Connection } from '../../mirakl/connection.ts';
import { arr, num, obj, str } from '../../mirakl/normalize.ts';
import { SHOPS } from '../../mirakl/operations.ts';
import { shapeResult } from '../../output/result.ts';
import type { ToolOutput } from '../../tool.ts';
import { where } from '../common.ts';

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

/** The shops whose name matches best, by the first tier that matches anything. */
export function matchShops(shops: readonly ShopName[], name: string): ShopName[] {
  const q = normalizeName(name);
  if (q === '') return [];
  const named = shops.map((s) => ({ s, n: normalizeName(s.shop_name) }));
  for (const test of [(n: string) => n === q, (n: string) => n.startsWith(q), (n: string) => n.includes(q)]) {
    const hits = named.filter((x) => test(x.n));
    if (hits.length > 0) return hits.map((x) => x.s);
  }
  const scored = named.map((x) => ({ s: x.s, score: overlap(q, x.n) })).filter((x) => x.score >= 0.5);
  const best = Math.max(0, ...scored.map((x) => x.score));
  return scored.filter((x) => x.score === best).map((x) => x.s);
}

async function readShops(ctx: ToolContext, conn: Connection): Promise<ShopList> {
  const key = `shop-names|${conn.credentialId}`;
  const hit = ctx.services.metadataCache.get(key) as ShopList | undefined;
  if (hit !== undefined) return hit;
  const shops: ShopName[] = [];
  let truncated = false;
  for (let page = 0; page < SHOP_PAGE_CAP; page++) {
    const { data } = await callMirakl(ctx, conn, SHOPS, {
      query: { paginate: true, max: PAGE_SIZE, offset: page * PAGE_SIZE },
    });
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
  const list: ShopList = { shops, truncated };
  ctx.services.metadataCache.set(key, list);
  return list;
}

export type ShopFilter =
  | { readonly kind: 'ids'; readonly ids: number[] | undefined }
  | { readonly kind: 'ambiguous'; readonly output: ToolOutput<Record<string, unknown>> };

/**
 * The shop ids a call filters by: the ids it was given, or the one shop its `shop_name` names. Refuses both together.
 * Several shops matching the name come back as a normal result (`kind: 'ambiguous'`) for the tool to return as is.
 * Seller refusal is the caller's `operatorOnly(conn, args, [..., 'shop_name'])`, run first.
 */
export async function resolveShopFilter(
  ctx: ToolContext,
  conn: Connection,
  args: { shop_name?: string | undefined },
  given: { shop_id?: number | undefined; shop_ids?: number[] | undefined },
  format?: 'auto' | 'table' | 'csv' | 'json',
): Promise<ShopFilter> {
  const ids = given.shop_ids ?? (given.shop_id === undefined ? undefined : [given.shop_id]);
  if (args.shop_name === undefined) return { kind: 'ids', ids };
  if (ids !== undefined)
    throw new MbError(ErrorCode.InputInvalid, 'Give shop_name or the shop id, not both.', {
      hint: 'Use shop_name alone, or the id alone (list_shops shows both).',
    });
  const list = await readShops(ctx, conn);
  const hits = matchShops(list.shops, args.shop_name);
  const [first] = hits;
  if (first === undefined)
    throw new MbError(ErrorCode.NotFound, `No shop on ${where(conn)} matches the name given.`, {
      hint: `Check the spelling or find the shop with list_shops.${list.truncated ? ` Only the first ${SHOP_PAGE_CAP * PAGE_SIZE} shops were searched.` : ''}`,
    });
  if (hits.length === 1) return { kind: 'ids', ids: [first.shop_id] };
  const rows = hits.slice(0, 20).map((s) => ({ shop_id: s.shop_id, shop_name: s.shop_name }));
  return {
    kind: 'ambiguous',
    output: shapeResult(ctx, {
      summary: `${hits.length} shops on ${where(conn)} match the name given; none was used. Repeat the call with the id of the one you mean.`,
      notes: hits.length > rows.length ? [`Showing ${rows.length} of ${hits.length} candidates.`] : [],
      format: format ?? 'auto',
      blocks: [{ source: 'candidate shops', rows, columns: ['shop_id', 'shop_name'] }],
      structured: { connection: conn.name, ambiguous: true, items: rows },
      meta: { rows: rows.length },
    }),
  };
}
