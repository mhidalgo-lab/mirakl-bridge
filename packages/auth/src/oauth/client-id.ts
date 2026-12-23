// SPDX-License-Identifier: Apache-2.0
// Client ID Metadata Document identifiers (ADR-0023, draft-ietf-oauth-client-id-metadata-document) and the
// `MB_OAUTH_CLIENT_HOSTS` allow-list. The identifier is checked as raw text, before any URL normalisation, because the
// document must name it byte for byte.
import { IdentityConfigError } from '../identity/errors.ts';

export const MAX_CLIENT_ID_LENGTH = 256;
export const CLIENT_HOSTS_VARIABLE = 'MB_OAUTH_CLIENT_HOSTS';

const PRINTABLE_ASCII = /^[\x21-\x7e]+$/;
const LABEL_CHARS = /^[A-Za-z0-9-]+$/;
const NUMBER_LABEL = /^(?:[0-9]+|0x[0-9a-f]*)$/i;
const TEST_LOOPBACK = /^http:\/\/127\.0\.0\.1:([1-9][0-9]{0,4})(\/.*)$/;

/** At least two dot-separated labels of letters, digits and inner hyphens. Linear: splits instead of backtracking. */
function isHostName(text: string): boolean {
  const labels = text.split('.');
  if (labels.length < 2) return false;
  return labels.every((l) => LABEL_CHARS.test(l) && !l.startsWith('-') && !l.endsWith('-'));
}

function pathIsClean(path: string): boolean {
  if (path === '' || path === '/') return false;
  for (const segment of path.split('/')) {
    const s = segment.toLowerCase().replace(/%2e/g, '.');
    if (s === '.' || s === '..') return false;
  }
  return true;
}

/** The host name (lower-case) of a CIMD identifier that passed `isCimdClientId`, else undefined. */
export function cimdHost(text: string): string | undefined {
  const m = /^(?:https:\/\/([^/?#]+)|http:\/\/(127\.0\.0\.1):[0-9]+)/.exec(text);
  const host = m?.[1] ?? m?.[2];
  return host?.toLowerCase();
}

export function isCimdClientId(text: string, options: { readonly testMode?: boolean } = {}): boolean {
  if (typeof text !== 'string' || text.length > MAX_CLIENT_ID_LENGTH || !PRINTABLE_ASCII.test(text))
    return false;
  if (text.includes('\\') || text.includes('#') || text.includes('@')) return false;
  const lb = TEST_LOOPBACK.exec(text);
  if (lb !== null) {
    if (options.testMode !== true || Number(lb[1]) > 65535) return false;
    const path = (lb[2] as string).split('?')[0] as string;
    return pathIsClean(path);
  }
  if (!text.startsWith('https://')) return false;
  const rest = text.slice(8);
  let hostEnd = 0;
  while (hostEnd < rest.length && rest[hostEnd] !== '/' && rest[hostEnd] !== '?') hostEnd++;
  const host = rest.slice(0, hostEnd);
  const afterHost = rest.slice(hostEnd);
  const q = afterHost.indexOf('?');
  const path = q < 0 ? afterHost : afterHost.slice(0, q);
  // No port (the default one only), no IPv4/IPv6 literal, at least two labels, last label not a number. A URL
  // parser reads a host that ends in a number, hexadecimal included (`0x7f.0x1`), as an IPv4 address.
  if (!isHostName(host) || NUMBER_LABEL.test(host.slice(host.lastIndexOf('.') + 1))) return false;
  // A host a URL parser rejects (an invalid `xn--` label) could never be fetched.
  return pathIsClean(path) && URL.canParse(text);
}

/** A host-pattern entry: a host name of at least two labels, optionally led by `*.`. */
const isHostPattern = (entry: string): boolean =>
  isHostName(entry.startsWith('*.') ? entry.slice(2) : entry) && entry === entry.toLowerCase();

/** The host patterns of `MB_OAUTH_CLIENT_HOSTS`, lower-cased and de-duplicated; no text means no restriction. */
export function parseClientHostPatterns(text?: string): readonly string[] {
  if (text === undefined || text.trim() === '') return [];
  const out: string[] = [];
  for (const raw of text.split(',')) {
    const entry = raw.trim().toLowerCase();
    if (entry.length > 253 || !isHostPattern(entry)) {
      throw new IdentityConfigError(
        CLIENT_HOSTS_VARIABLE,
        `${CLIENT_HOSTS_VARIABLE} has an entry that is not a host name (use example.com or *.example.com, comma-separated).`,
      );
    }
    if (!out.includes(entry)) out.push(entry);
    if (out.length > 100) {
      throw new IdentityConfigError(
        CLIENT_HOSTS_VARIABLE,
        `${CLIENT_HOSTS_VARIABLE} has more than 100 entries.`,
      );
    }
  }
  return out;
}

/** Whether `host` (a host name, or `host:port`) matches a pattern; no patterns allow any host. */
export function clientHostAllowed(host: string, patterns: readonly string[]): boolean {
  if (patterns.length === 0) return true;
  const h = host.toLowerCase().replace(/:[0-9]+$/, '');
  for (const p of patterns) {
    if (p.startsWith('*.')) {
      const base = p.slice(2);
      if (h === base || h.endsWith(`.${base}`)) return true;
    } else if (h === p) {
      return true;
    }
  }
  return false;
}
