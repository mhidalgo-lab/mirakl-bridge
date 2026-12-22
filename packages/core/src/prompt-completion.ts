// SPDX-License-Identifier: Apache-2.0
// Argument completion for prompts (P6-15): connection names from the caller's own configuration, and shop names from
// the shop list already cached for the connection. Completion never makes a request: a cold cache completes nothing.
// Shop names are upstream text that a person may paste into a prompt argument, so they are reduced to a safe character
// set and capped at 60 characters.
import type { ToolContext } from './context.ts';
import { cleanText } from './output/text.ts';
import { shopAllowlist } from './tools/common.ts';
import { normalizeName, shopNamesCacheKeys } from './tools/shops/resolve-shop.ts';

/** Most values offered, and the longest one. */
export const COMPLETION_MAX_VALUES = 20;
export const COMPLETION_MAX_LENGTH = 100;

const tidy = (v: string): string => cleanText(v).replace(/\s+/g, ' ').trim().slice(0, COMPLETION_MAX_LENGTH);

/** Longest shop-name completion value. */
export const SHOP_COMPLETION_MAX_LENGTH = 60;
/**
 * A completed shop name can be pasted into a prompt argument and then lands, JSON-quoted, in a user message outside any
 * envelope: only letters, digits, space and & ' . , - survive; everything else is dropped (not replaced).
 */
const UNSAFE_SHOP_CHARS = /[^\p{L}\p{N} &'.,-]/gu;
export const safeShopName = (v: string): string =>
  cleanText(v.slice(0, 400))
    .replace(/\s+/g, ' ')
    .replace(UNSAFE_SHOP_CHARS, '')
    .replace(/ {2,}/g, ' ')
    .trim()
    .slice(0, SHOP_COMPLETION_MAX_LENGTH)
    .trim();

function finish(values: Iterable<string>, clean: (v: string) => string = tidy): string[] {
  const out = new Set<string>();
  for (const v of values) {
    const t = clean(v);
    if (t !== '') out.add(t);
    if (out.size >= COMPLETION_MAX_VALUES) break;
  }
  return [...out];
}

export function completeConnection(ctx: ToolContext, typed: string): string[] {
  const t = typed.toLowerCase();
  return finish(ctx.connections.names().filter((n) => n.toLowerCase().includes(t)));
}

/**
 * Operator connections only (seller connections have no shop list); cache only, never a request. The cached list holds
 * every shop of the credential (it is shared by everyone who uses it), so a grant narrowed to a shop allowlist is
 * offered the names of its granted shops only (P2-12).
 */
export async function completeShop(
  ctx: ToolContext,
  typed: string,
  connection: string | undefined,
): Promise<string[]> {
  let conn: ReturnType<ToolContext['connections']['get']>;
  try {
    conn = ctx.connections.get(connection);
  } catch {
    return [];
  }
  if (conn.role !== 'operator') return [];
  // The keys `resolve-shop.ts` keeps the shop list under: the grant's own list first, then the credential's.
  let hit: { shops?: ReadonlyArray<{ shop_id?: unknown; shop_name?: unknown }> } | undefined;
  for (const key of await shopNamesCacheKeys(conn)) {
    hit = ctx.services.metadataCache.get(key) as typeof hit;
    if (hit !== undefined) break;
  }
  if (!Array.isArray(hit?.shops)) return [];
  const t = normalizeName(typed);
  const granted = shopAllowlist(conn);
  const names = hit.shops
    .filter((s) => granted === undefined || (typeof s.shop_id === 'number' && granted.includes(s.shop_id)))
    .map((s) => (typeof s.shop_name === 'string' ? s.shop_name : ''))
    .filter((n) => n !== '' && (t === '' || normalizeName(n).includes(t)));
  return finish(names, safeShopName);
}
