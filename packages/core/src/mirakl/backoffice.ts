// SPDX-License-Identifier: Apache-2.0
// Links to the Mirakl back office (ADR-0026): the connection's instance origin plus a path template from
// configuration. No path is built in, because none is documented publicly or verified. A link is text for a person;
// the server never requests it.

import { encodePathValue } from './client.ts';
import type { Role } from './connection.ts';

export const LINK_KINDS = ['order', 'offer', 'shop', 'product_import', 'offer_import'] as const;
export type LinkKind = (typeof LINK_KINDS)[number];

/** The path templates of one connection. */
export type BackofficeLinks = Readonly<Partial<Record<LinkKind, string>>>;
/** The path templates of a host that serves both roles: the two back offices are different sites. */
export type RoleBackofficeLinks = Readonly<Partial<Record<Role, BackofficeLinks>>>;

const PLACEHOLDERS: Readonly<Record<LinkKind, string>> = Object.freeze({
  order: '{order_id}',
  offer: '{offer_id}',
  shop: '{shop_id}',
  product_import: '{import_id}',
  offer_import: '{import_id}',
});

export const MAX_LINK_TEMPLATE_CHARS = 200;
const TEMPLATE_CHARS_RE = /^\/[A-Za-z0-9._~\-/?&=#{}]*$/;

/** What is wrong with one template, in our words and without repeating it; undefined when it is usable. */
export function linkTemplateProblem(kind: LinkKind, template: unknown): string | undefined {
  const placeholder = PLACEHOLDERS[kind];
  if (typeof template !== 'string') return 'must be a text value';
  if (template.length > MAX_LINK_TEMPLATE_CHARS)
    return `must be at most ${MAX_LINK_TEMPLATE_CHARS} characters`;
  if (!TEMPLATE_CHARS_RE.test(template))
    return 'must be a path that starts with "/" (no scheme or host) of letters, digits and . _ ~ - / ? & = #';
  if (template.includes('//') || template.includes('..')) return 'must not contain "//" or ".."';
  const parts = template.split(placeholder);
  if (parts.length !== 2 || /[{}]/.test(parts.join('')))
    return `must contain ${placeholder} exactly once and no other braces`;
  // A dot next to the value could turn into a dot segment.
  if (parts[0]?.endsWith('.') || parts[1]?.startsWith('.'))
    return `must not put a dot next to ${placeholder}`;
  return undefined;
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v);

/** One connection's templates; throws an `Error` naming `where` and the key, never a value. */
export function parseBackofficeLinks(value: unknown, where: string): BackofficeLinks {
  if (!isObject(value)) throw new Error(`${where} must be an object with the keys ${LINK_KINDS.join(', ')}.`);
  const out: Partial<Record<LinkKind, string>> = {};
  for (const [key, template] of Object.entries(value)) {
    if (!(LINK_KINDS as readonly string[]).includes(key))
      throw new Error(`${where} has an unknown key. Valid keys: ${LINK_KINDS.join(', ')}.`);
    const problem = linkTemplateProblem(key as LinkKind, template);
    if (problem !== undefined) throw new Error(`${where}.${key} ${problem}.`);
    out[key as LinkKind] = template as string;
  }
  return Object.freeze(out);
}

/** `MB_BACKOFFICE_LINKS`: JSON `{"operator":{...},"seller":{...}}`. */
export function parseRoleBackofficeLinks(text: string, name: string): RoleBackofficeLinks {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Error(`${name} must be JSON such as {"seller":{"order":"/your/path/{order_id}"}}.`);
  }
  if (!isObject(value) || Object.keys(value).some((k) => k !== 'operator' && k !== 'seller'))
    throw new Error(`${name} must be a JSON object with the keys operator and seller.`);
  const out: Partial<Record<Role, BackofficeLinks>> = {};
  for (const [role, links] of Object.entries(value))
    out[role as Role] = parseBackofficeLinks(links, `${name}.${role}`);
  return Object.freeze(out);
}

/**
 * The link for one record, or undefined: no template, an id `buildUrl` would refuse, or a result that is not exactly
 * a URL on the instance's own origin.
 */
export function backofficeUrl(
  conn: { readonly apiBase: string; readonly backofficeLinks?: BackofficeLinks },
  kind: LinkKind,
  id: string | number | undefined,
): string | undefined {
  const template = conn.backofficeLinks?.[kind];
  if (template === undefined || id === undefined || linkTemplateProblem(kind, template) !== undefined)
    return undefined;
  const value = encodePathValue(String(id));
  if (value === undefined) return undefined;
  const origin = new URL(conn.apiBase).origin;
  const url = `${origin}${template.replace(PLACEHOLDERS[kind], () => value)}`;
  const parsed = new URL(url);
  return parsed.origin === origin && parsed.href === url ? url : undefined;
}
