// SPDX-License-Identifier: Apache-2.0
// Responses, cookies and headers of the panel's pages: one place for the ADR-0022 header set.
import { PERMISSIONS_POLICY } from '@mirakl-bridge/admin-ui';

/** The panel's Content-Security-Policy: scripts and styles from this origin only, nothing inline, no framing. */
export const PANEL_CSP =
  "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'";

/** Sets the panel's headers on a response (a copy when its headers are immutable). */
export function withPanelHeaders(res: Response): Response {
  const apply = (h: Headers) => {
    h.set('content-security-policy', PANEL_CSP);
    h.set('cache-control', 'no-store');
    // Not no-referrer: with it browsers send `Origin: null` on form POSTs, which the Origin check refuses (ADR-0022
    // amendment). same-origin still sends nothing to other sites.
    h.set('referrer-policy', 'same-origin');
    h.set('x-content-type-options', 'nosniff');
    h.set('x-frame-options', 'DENY');
    // Found by the ZAP baseline: browser features the panel never uses are off, and the page is isolated from other
    // origins' windows and resources.
    h.set('permissions-policy', PERMISSIONS_POLICY);
    h.set('cross-origin-opener-policy', 'same-origin');
    h.set('cross-origin-embedder-policy', 'require-corp');
    h.set('cross-origin-resource-policy', 'same-origin');
  };
  try {
    apply(res.headers);
    return res;
  } catch {
    const headers = new Headers(res.headers);
    apply(headers);
    return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
  }
}

export function htmlResponse(body: string, status = 200, cookies: readonly string[] = []): Response {
  const headers = new Headers({ 'content-type': 'text/html; charset=utf-8' });
  for (const c of cookies) headers.append('set-cookie', c);
  return new Response(body, { status, headers });
}

export function redirectResponse(location: string, cookies: readonly string[] = [], status = 303): Response {
  const headers = new Headers({ location });
  for (const c of cookies) headers.append('set-cookie', c);
  return new Response(null, { status, headers });
}

/** The value of cookie `name` in a `Cookie` header, or undefined (first one wins; a duplicate is not trusted over it). */
export function readCookie(header: string | null | undefined, name: string): string | undefined {
  if (header === null || header === undefined || header.length > 8192) return undefined;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq < 0) continue;
    if (part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim();
  }
  return undefined;
}

export interface CookieOptions {
  readonly secure: boolean;
  /** Seconds; 0 clears the cookie. */
  readonly maxAge: number;
}

/** `Set-Cookie` text: HttpOnly, SameSite=Lax (the provider's redirect back is a top-level navigation), Path=/, Secure on https. */
export function setCookie(name: string, value: string, o: CookieOptions): string {
  return `${name}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${Math.max(0, Math.floor(o.maxAge))}${o.secure ? '; Secure' : ''}`;
}

export const clearCookie = (name: string, secure: boolean): string =>
  setCookie(name, '', { secure, maxAge: 0 });

const AUTHORIZE_PATH = '/oauth/authorize';
const AUTHORIZE_QUERY_MAX = 2048;

/**
 * A same-origin relative path inside the panel (`/account...`, `/admin...` but neither the admin API nor the bootstrap
 * page), or `/oauth/authorize` with a query of at most 2048 characters, or `fallback`. Everything else, an absolute URL, `//host`, a backslash, a control character, is refused.
 */
export function safeReturn(value: string | null | undefined, fallback = '/account'): string {
  if (value === null || value === undefined || value.length === 0) return fallback;
  // The one longer path: the authorization URL an OAuth client sent a signed-out person to (ADR-0023), query up to 2048.
  const authorize = value === AUTHORIZE_PATH || value.startsWith(`${AUTHORIZE_PATH}?`);
  if (value.length > (authorize ? AUTHORIZE_PATH.length + AUTHORIZE_QUERY_MAX : 300)) return fallback;
  if (!value.startsWith('/') || value.startsWith('//') || /[\\\p{Cc}]/u.test(value)) return fallback;
  let url: URL;
  try {
    url = new URL(value, 'https://panel.invalid');
  } catch {
    return fallback;
  }
  if (url.origin !== 'https://panel.invalid') return fallback;
  const path = url.pathname;
  if (path === AUTHORIZE_PATH)
    return url.search.length > AUTHORIZE_QUERY_MAX ? fallback : `${path}${url.search}`;
  const inArea = /^\/(account|admin)(\/|$)/.test(path);
  if (!inArea || /^\/admin\/(api|bootstrap)(\/|$)/.test(path)) return fallback;
  return `${path}${url.search}`;
}
