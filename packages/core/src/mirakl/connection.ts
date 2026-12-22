// SPDX-License-Identifier: Apache-2.0
// A connection is "which Mirakl instance, as whom": the instance address, the role of the credential (operator or
// seller), how it authenticates, and for a seller user with several shops, which shop. Every answer depends on all of
// them, so they are configured explicitly and shown back by `whoami` (ADR-0011). Nothing here comes from a request.
import { ErrorCode, MbError } from '../errors.ts';
import type { Secret } from '../secret.ts';
import { type BackofficeLinks, LINK_KINDS, linkTemplateProblem } from './backoffice.ts';
import { apiBaseProblems, normaliseApiBase, tokenUrlProblems } from './endpoints.ts';

/** Whose API the credential opens: the operator API or the seller (shop) API (ADR-0006). */
export type Role = 'operator' | 'seller';
export const ROLES: readonly Role[] = Object.freeze(['operator', 'seller']);

/**
 * How the credential is presented (docs/RESEARCH.md §2):
 * - `api-key`: the key as the whole `Authorization` value (seller shop keys, legacy operator front keys);
 * - `bearer`: `Authorization: Bearer <token>` (operator API tokens);
 * - `oauth2`: client credentials exchanged at the authentication server for a short-lived bearer token.
 */
export type AuthKind = 'api-key' | 'bearer' | 'oauth2';
export const AUTH_KINDS: readonly AuthKind[] = Object.freeze(['api-key', 'bearer', 'oauth2']);

export type ConnectionAuth =
  | { readonly kind: 'api-key' | 'bearer'; readonly secret: Secret }
  | {
      readonly kind: 'oauth2';
      readonly clientId: string;
      readonly clientSecret: Secret;
      /** Token endpoint of the authentication server (fixed list or `*.mirakl.net`, see endpoints.ts). */
      readonly tokenUrl: string;
    };

export interface Connection {
  /** Configured name ("default" in env mode). Our own label, safe to show. */
  readonly name: string;
  /** The instance API base, normalised to end in `/api` (https only). */
  readonly apiBase: string;
  readonly role: Role;
  readonly auth: ConnectionAuth;
  /** Seller users with access to several shops: the shop every call acts for (`shop_id`). */
  readonly shopId?: number;
  /** Locale for localised labels (`locale` query parameter), e.g. `en_US`. */
  readonly locale?: string;
  /**
   * Show customer personal data (names, addresses, phone, notification email) in tool results. Off unless the
   * configuration turns it on for this connection (ADR-0013).
   */
  readonly customerData?: boolean;
  /**
   * Allow the accounting tools (invoices and credit notes, read only) on this connection. Off unless the configuration
   * turns it on (ADR-0017).
   */
  readonly accounting?: boolean;
  /**
   * Allow write tools on this connection (ADR-0024). Off unless every write switch is on: on stdio the connection's
   * `writes` setting and `MB_WRITES_EXPERIMENTAL`; on a team server the deployment, the workspace, the grant and the
   * token. The write runner refuses a write planned on a connection without it.
   */
  readonly writes?: boolean;
  /**
   * Operator role only: the shops this caller may see (a team grant, ADR-0018). Sorted, unique, frozen. Absent: every
   * shop of the connection. Tools narrow their shop arguments to it and refuse other shops before any request
   * (docs/dev/tool-conventions.md, "Shop scope").
   */
  readonly shopAllowlist?: readonly number[];
  /**
   * Path templates of this connection's back office (ADR-0026). Absent: results carry no links. From configuration
   * only.
   */
  readonly backofficeLinks?: BackofficeLinks;
  /** The credential is the caller's own key, sent with this request and stored nowhere (pass-through workspaces). */
  readonly passThrough?: boolean;
  /** Stable id for limiter and token-cache scoping (never the secret). */
  readonly credentialId: string;
}

/** Most shops one allowlist may hold. */
export const MAX_SHOP_ALLOWLIST = 1000;

const NAME_RE = /^[a-z][a-z0-9_-]{0,31}$/;
const LOCALE_RE = /^[a-z]{2,3}(?:_[A-Z]{2})?$/;
const CLIENT_ID_RE = /^[A-Za-z0-9._:-]{1,200}$/;

export function isConnectionName(name: string): boolean {
  return NAME_RE.test(name);
}

/**
 * Says what is wrong with an OAuth client id without repeating it: control characters (often left by a terminal's
 * paste), spaces, other characters by class, or the length.
 */
function clientIdProblem(id: string): string {
  const found = new Set<string>();
  for (const ch of id) {
    if (/[A-Za-z0-9._:-]/.test(ch)) continue;
    // biome-ignore lint/suspicious/noControlCharactersInRegex: detecting control characters is the point
    if (/[\u0000-\u001f\u007f]/.test(ch))
      found.add('control characters (a terminal paste can add them; type or paste again)');
    else if (/\s/.test(ch)) found.add('spaces');
    else if (/["'`]/.test(ch)) found.add('quotes (remove them)');
    else if (/[\x21-\x7e]/.test(ch)) found.add(`"${ch}"`);
    else found.add('non-ASCII characters');
  }
  if (found.size === 0) return `OAuth client id must be 1 to 200 characters (it has ${id.length})`;
  return `OAuth client id may only contain letters, digits, ".", "_", ":" and "-"; it contains ${[...found].join(', ')}`;
}

/** Problems with a connection's fields, in our words (configuration validation and `doctor`). */
export function connectionProblems(c: Omit<Connection, 'credentialId'>): string[] {
  const problems: string[] = [];
  if (!isConnectionName(c.name))
    problems.push(`connection name "${c.name.slice(0, 40)}" must be lowercase letters, digits, - or _`);
  problems.push(...apiBaseProblems(c.apiBase));
  if (!(ROLES as readonly string[]).includes(c.role)) problems.push('role must be operator or seller');
  if (c.auth.kind === 'oauth2') {
    if (!CLIENT_ID_RE.test(c.auth.clientId)) problems.push(clientIdProblem(c.auth.clientId));
    problems.push(...tokenUrlProblems(c.auth.tokenUrl));
    if (c.role === 'seller')
      problems.push('OAuth client credentials are for the operator API; sellers use a shop API key');
  }
  if (c.shopId !== undefined) {
    if (!Number.isInteger(c.shopId) || c.shopId < 1) problems.push('shop id must be a positive integer');
    if (c.role !== 'seller') problems.push('a shop id only applies to the seller role');
  }
  if (c.shopAllowlist !== undefined) {
    const list = c.shopAllowlist;
    if (c.role !== 'operator') problems.push('a shop allowlist only applies to the operator role');
    if (!Array.isArray(list) || list.length === 0)
      problems.push('a shop allowlist must name at least one shop (leave it out for every shop)');
    else if (list.length > MAX_SHOP_ALLOWLIST)
      problems.push(`a shop allowlist holds at most ${MAX_SHOP_ALLOWLIST} shops`);
    else if (list.some((id) => !Number.isInteger(id) || id < 1))
      problems.push('shop allowlist ids must be positive integers');
    else if (new Set(list).size !== list.length) problems.push('shop allowlist ids must be unique');
  }
  if (c.locale !== undefined && !LOCALE_RE.test(c.locale)) problems.push('locale must look like en_US');
  for (const kind of LINK_KINDS) {
    const template = c.backofficeLinks?.[kind];
    if (template === undefined) continue;
    const problem = linkTemplateProblem(kind, template);
    if (problem !== undefined) problems.push(`back-office link "${kind}" ${problem}`);
  }
  return problems;
}

/** Builds a validated connection; throws with every problem listed. */
export function makeConnection(
  raw: Omit<Connection, 'credentialId' | 'apiBase'> & { apiBase: string },
): Connection {
  const c = { ...raw, apiBase: normaliseApiBase(raw.apiBase) };
  const problems = connectionProblems(c);
  if (problems.length > 0) throw new Error(problems.join('; '));
  const { shopAllowlist, ...rest } = c;
  return {
    ...rest,
    ...(shopAllowlist === undefined
      ? {}
      : { shopAllowlist: Object.freeze([...shopAllowlist].sort((a, b) => a - b)) }),
    credentialId: `connection:${c.name}`,
  };
}

const SHOWN_SHOPS = 20;

/** The allowlist for `whoami`: the ids when few, else a count. Our own configuration, never upstream text. */
export function describeShops(list: readonly number[]): string {
  return list.length <= SHOWN_SHOPS
    ? `granted: ${list.join(', ')}`
    : `granted: ${list.length} shops (first ${SHOWN_SHOPS}: ${list.slice(0, SHOWN_SHOPS).join(', ')})`;
}

/** What a connection looks like to an agent: our configuration, never a secret. */
export function describeConnection(c: Connection): Record<string, string> {
  return {
    connection: c.name,
    instance: c.apiBase,
    role: c.role,
    auth: c.auth.kind,
    credential:
      c.auth.kind === 'oauth2'
        ? `client ${c.auth.clientId}, secret ${c.auth.clientSecret.hint()}`
        : c.auth.secret.hint(),
    ...(c.auth.kind === 'oauth2' ? { tokenUrl: c.auth.tokenUrl } : {}),
    ...(c.shopId === undefined ? {} : { shopId: String(c.shopId) }),
    ...(c.locale === undefined ? {} : { locale: c.locale }),
    customerData: c.customerData === true ? 'shown' : 'hidden',
    accounting: c.accounting === true ? 'on' : 'off',
    writes: c.writes === true ? 'on' : 'off',
    ...(c.shopAllowlist === undefined ? {} : { shops: describeShops(c.shopAllowlist) }),
  };
}

/** The connections one caller may use. */
export class ConnectionSet {
  readonly #connections: ReadonlyMap<string, Connection>;
  readonly defaultName: string;

  constructor(connections: readonly Connection[], defaultName?: string) {
    if (connections.length === 0) throw new Error('A ConnectionSet needs at least one connection.');
    this.#connections = new Map(connections.map((c) => [c.name, c]));
    const first = connections[0] as Connection;
    this.defaultName = defaultName ?? first.name;
    if (!this.#connections.has(this.defaultName))
      throw new Error(`Default connection "${this.defaultName}" is not defined.`);
  }

  names(): string[] {
    return [...this.#connections.keys()];
  }

  all(): Connection[] {
    return [...this.#connections.values()];
  }

  /** Roles present in the set: the server offers a tool when at least one connection can run it. */
  roles(): Set<Role> {
    return new Set(this.all().map((c) => c.role));
  }

  get(name?: string): Connection {
    const key = name ?? this.defaultName;
    const c = this.#connections.get(key);
    if (c === undefined) {
      // A name that is not even well formed is never echoed: it may be arbitrary text.
      const shown = NAME_RE.test(key) ? `named "${key}"` : 'with that name';
      throw new MbError(ErrorCode.ConnectionUnknown, `There is no connection ${shown}.`, {
        hint: `Use one of: ${this.names().join(', ')}. Run whoami to see what each one points at.`,
      });
    }
    return c;
  }
}
