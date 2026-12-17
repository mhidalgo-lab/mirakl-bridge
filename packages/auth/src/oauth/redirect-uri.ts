// SPDX-License-Identifier: Apache-2.0
// Redirect URIs (ADR-0023, RFC 8252, RFC 6749 section 3.1.2). Registered and requested URIs are compared as strings, so
// the syntax accepted here is deliberately narrow: printable ASCII only, a lower-case scheme, no fragment, no user
// info, no backslashes, at most 512 characters. The one loose comparison is the port of a loopback `http` URI.

export const MAX_REDIRECT_URI_LENGTH = 512;
export const MAX_REDIRECT_URIS = 10;

/** Schemes that would run script, read local data or reach a system handler instead of opening an app. */
const FORBIDDEN_SCHEMES: ReadonlySet<string> = new Set([
  'javascript',
  'data',
  'file',
  'vbscript',
  'about',
  'blob',
  'filesystem',
  'ws',
  'wss',
  // Handlers that open a program or a browser feature of the operating system.
  'search-ms',
  'search',
  'shell',
  'ftp',
  'jar',
  'intent',
  'content',
  'res',
  'view-source',
  'chrome',
  'chrome-extension',
  'moz-extension',
  'resource',
  'smb',
  'nfs',
  'telnet',
  'ssh',
  'mailto',
  'tel',
  'sms',
]);

/** `ms-*` is the family of Windows URI handlers (`ms-msdt`, `ms-officecmd`, ...). */
const schemeForbidden = (scheme: string): boolean =>
  FORBIDDEN_SCHEMES.has(scheme) || scheme.startsWith('ms-');

const PRINTABLE_ASCII = /^[\x21-\x7e]+$/;
const SCHEME = /^([a-z][a-z0-9+.-]{0,63}):/;
const HOST_CHARS = /^[A-Za-z0-9.-]+$/;
const PORT_DIGITS = /^[0-9]{1,5}$/;
const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(['127.0.0.1', '[::1]', 'localhost']);

export type RedirectUriCheck = { readonly ok: true } | { readonly ok: false; readonly reason: string };

const refuse = (reason: string): RedirectUriCheck => ({ ok: false, reason });

interface Parts {
  readonly scheme: string;
  readonly host: string;
  readonly port: string | undefined;
  /** Everything after the authority (path and query). */
  readonly rest: string;
}

const isAlnum = (ch: string | undefined): boolean => ch !== undefined && /^[A-Za-z0-9]$/.test(ch);

/** `host[:port]` of a plain authority, or undefined. Index-based and linear: no regular expression can backtrack. */
function splitAuthority(authority: string): { host: string; port: string | undefined } | undefined {
  let host = authority;
  let port: string | undefined;
  if (authority.startsWith('[')) {
    if (!authority.startsWith('[::1]')) return undefined;
    host = '[::1]';
    const after = authority.slice(5);
    if (after !== '') {
      if (!after.startsWith(':')) return undefined;
      port = after.slice(1);
    }
  } else {
    const colon = authority.indexOf(':');
    if (colon >= 0) {
      host = authority.slice(0, colon);
      port = authority.slice(colon + 1);
    }
    if (!HOST_CHARS.test(host) || !isAlnum(host[0]) || !isAlnum(host[host.length - 1])) return undefined;
  }
  if (port !== undefined && !PORT_DIGITS.test(port)) return undefined;
  return { host, port };
}

/** Splits `http(s)://authority rest` without URL normalisation; undefined when the authority is not plain. */
function httpParts(text: string): Parts | undefined {
  const scheme = text.startsWith('https://') ? 'https' : text.startsWith('http://') ? 'http' : undefined;
  if (scheme === undefined) return undefined;
  const start = scheme.length + 3;
  let end = start;
  while (end < text.length && text[end] !== '/' && text[end] !== '?' && text[end] !== '#') end++;
  const a = splitAuthority(text.slice(start, end));
  if (a === undefined) return undefined;
  return { scheme, host: a.host, port: a.port, rest: text.slice(end) };
}

const validPort = (port: string | undefined): boolean =>
  port === undefined || (/^[1-9][0-9]{0,4}$/.test(port) && Number(port) <= 65535);

/** `options.testMode` is accepted for symmetry with the other validators; no redirect rule depends on it. */
export function validateRedirectUri(
  text: string,
  _options: { readonly testMode?: boolean } = {},
): RedirectUriCheck {
  if (typeof text !== 'string' || text === '') return refuse('empty');
  if (text.length > MAX_REDIRECT_URI_LENGTH) return refuse('too long');
  if (!PRINTABLE_ASCII.test(text)) return refuse('not printable ASCII');
  if (text.includes('\\')) return refuse('backslash');
  if (text.includes('#')) return refuse('fragment');
  const s = SCHEME.exec(text);
  if (!s) return refuse('no lower-case scheme');
  const scheme = s[1] as string;
  if (scheme === 'http' || scheme === 'https') {
    const p = httpParts(text);
    if (p === undefined) return refuse('malformed authority (user info, bad host or missing //)');
    if (!validPort(p.port)) return refuse('bad port');
    if (p.rest !== '' && !p.rest.startsWith('/') && !p.rest.startsWith('?')) return refuse('malformed path');
    if (scheme === 'http') {
      if (!LOOPBACK_HOSTS.has(p.host)) return refuse('http is only for loopback hosts');
    } else if (p.host.startsWith('[')) {
      return refuse('IP literal host');
    }
    try {
      new URL(text);
    } catch {
      return refuse('not a URL');
    }
    return { ok: true };
  }
  if (schemeForbidden(scheme)) return refuse('scheme not allowed');
  if (text.length === scheme.length + 1) return refuse('nothing after the scheme');
  return { ok: true };
}

/**
 * Whether `requested` is one of `registered`: equal as strings, except that for a loopback `http` URI the port is
 * ignored (RFC 8252 section 7.3) and everything else (host, path, query) must still be equal. A `requested` that is
 * not itself a valid redirect URI never matches.
 */
export function redirectUriMatches(registered: readonly string[], requested: string): boolean {
  if (!validateRedirectUri(requested).ok) return false;
  const want = httpParts(requested);
  const loopback = want !== undefined && want.scheme === 'http';
  for (const r of registered) {
    if (r === requested) return true;
    if (!loopback) continue;
    const have = httpParts(r);
    if (
      have?.scheme === 'http' &&
      have.host === want.host &&
      have.rest === want.rest &&
      validPort(have.port)
    ) {
      return true;
    }
  }
  return false;
}

export interface RedirectTarget {
  readonly kind: 'web' | 'loopback' | 'native';
  /** What the consent screen shows: the host, "this computer", or the scheme. */
  readonly label: string;
}

export function redirectTarget(uri: string): RedirectTarget {
  const s = SCHEME.exec(uri);
  const scheme = s?.[1];
  if (scheme === 'http' || scheme === 'https') {
    const p = httpParts(uri);
    if (p !== undefined) {
      if (scheme === 'http' && LOOPBACK_HOSTS.has(p.host))
        return { kind: 'loopback', label: 'this computer' };
      return {
        kind: 'web',
        label: p.port === undefined ? p.host.toLowerCase() : `${p.host.toLowerCase()}:${p.port}`,
      };
    }
  }
  return { kind: 'native', label: scheme ?? 'an app' };
}
