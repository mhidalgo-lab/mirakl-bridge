// SPDX-License-Identifier: Apache-2.0
// Argument completion for prompts (P6-15): connection names from the caller's own configuration, and shop names from
// the shop list already cached for the connection. Completion never makes a request: a cold cache completes nothing.
// Shop names are upstream text going to the client's UI, so they are cleaned and length-capped like any other.
import type { ToolContext } from './context.ts';
import { cleanText } from './output/text.ts';
import { normalizeName } from './tools/shops/resolve-shop.ts';

/** Most values offered, and the longest one. */
export const COMPLETION_MAX_VALUES = 20;
export const COMPLETION_MAX_LENGTH = 100;

/** Where `resolve-shop.ts` keeps the shop list per credential (same key; its tests pin the shape). */
const shopCacheKey = (credentialId: string): string => `shop-names|${credentialId}`;

const tidy = (v: string): string => cleanText(v).replace(/\s+/g, ' ').trim().slice(0, COMPLETION_MAX_LENGTH);

function finish(values: Iterable<string>): string[] {
  const out = new Set<string>();
  for (const v of values) {
    const t = tidy(v);
    if (t !== '') out.add(t);
    if (out.size >= COMPLETION_MAX_VALUES) break;
  }
  return [...out];
}

export function completeConnection(ctx: ToolContext, typed: string): string[] {
  const t = typed.toLowerCase();
  return finish(ctx.connections.names().filter((n) => n.toLowerCase().includes(t)));
}

/** Operator connections only (seller connections have no shop list); cache only, never a request. */
export function completeShop(ctx: ToolContext, typed: string, connection: string | undefined): string[] {
  let conn: ReturnType<ToolContext['connections']['get']>;
  try {
    conn = ctx.connections.get(connection);
  } catch {
    return [];
  }
  if (conn.role !== 'operator') return [];
  const hit = ctx.services.metadataCache.get(shopCacheKey(conn.credentialId)) as
    | { shops?: ReadonlyArray<{ shop_name?: unknown }> }
    | undefined;
  if (!Array.isArray(hit?.shops)) return [];
  const t = normalizeName(typed);
  const names = hit.shops
    .map((s) => (typeof s.shop_name === 'string' ? s.shop_name : ''))
    .filter((n) => n !== '' && (t === '' || normalizeName(n).includes(t)));
  return finish(names);
}
