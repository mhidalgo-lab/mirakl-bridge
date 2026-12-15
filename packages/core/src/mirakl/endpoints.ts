// SPDX-License-Identifier: Apache-2.0
// Where requests may go (ADR-0007, THREAT_MODEL T3). Every Mirakl customer has its own instance address, so the API
// host is configuration, not a fixed list: it must be https, without credentials, query or fragment, and it is chosen
// once at startup, never from a request. Redirects are never followed (outbound.ts). The OAuth token endpoint is
// stricter: an https host under mirakl.net, because the client secret is sent there.

/** Drops trailing `/` characters in linear time (a `/\/+$/` regex backtracks on long runs of slashes). */
export function trimTrailingSlashes(value: string): string {
  let end = value.length;
  while (end > 0 && value.charCodeAt(end - 1) === 47) end--;
  return value.slice(0, end);
}

/** Token endpoints of the Mirakl authentication server (docs/RESEARCH.md §2). */
export const KNOWN_TOKEN_URLS: readonly string[] = Object.freeze([
  'https://auth.mirakl.net/oauth/token',
  'https://auth-test.mirakl.net/oauth/token',
  'https://auth-preprod.mirakl.net/oauth/token',
  'https://auth-dev.mirakl.net/oauth/token',
]);

export const DEFAULT_TOKEN_URL = 'https://auth.mirakl.net/oauth/token';

const MIRAKL_HOST_RE = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+mirakl\.net$/;

function parse(url: string): URL | undefined {
  try {
    return new URL(url);
  } catch {
    return undefined;
  }
}

/** True for a host under mirakl.net (instances usually are; a custom domain is allowed but flagged by whoami). */
export function isMiraklHost(hostname: string): boolean {
  return MIRAKL_HOST_RE.test(hostname.toLowerCase());
}

/**
 * The API base as requests use it: scheme, host, port and path, with `/api` appended when missing and no trailing
 * slash. `https://acme.mirakl.net`, `https://acme.mirakl.net/` and `https://acme.mirakl.net/api/` all become
 * `https://acme.mirakl.net/api`. Unparseable input is returned trimmed, for `apiBaseProblems` to report.
 */
export function normaliseApiBase(raw: string): string {
  const u = parse(raw.trim());
  if (u === undefined) return raw.trim();
  const path = trimTrailingSlashes(u.pathname);
  const withApi = /\/api$/.test(path) ? path : `${path}/api`;
  return `${u.protocol}//${u.host}${withApi}`;
}

export function apiBaseProblems(apiBase: string): string[] {
  const u = parse(apiBase);
  if (u === undefined)
    return ['the instance URL is not a valid URL (example: https://your-instance.mirakl.net)'];
  const problems: string[] = [];
  if (u.protocol !== 'https:') problems.push('the instance URL must use https');
  if (u.username !== '' || u.password !== '') problems.push('the instance URL must not contain credentials');
  if (u.search !== '' || u.hash !== '') problems.push('the instance URL must not have a query or fragment');
  if (!/\/api$/.test(u.pathname)) problems.push('the instance URL path must end in /api');
  return problems;
}

export function tokenUrlProblems(tokenUrl: string): string[] {
  const u = parse(tokenUrl);
  if (u === undefined) return ['the OAuth token URL is not a valid URL'];
  const problems: string[] = [];
  if (u.protocol !== 'https:') problems.push('the OAuth token URL must use https');
  if (!isMiraklHost(u.hostname)) problems.push('the OAuth token URL must be on a mirakl.net host');
  if (u.username !== '' || u.password !== '' || u.search !== '' || u.hash !== '')
    problems.push('the OAuth token URL must be a plain URL without credentials, query or fragment');
  return problems;
}

/**
 * A test-only override must be plain HTTP or HTTPS on a loopback address: the fake upstream the smoke test and the
 * e2e tests start. Anything else is refused, so a misconfigured override can never send a key off the machine.
 */
export function isLoopbackEndpoint(url: string): boolean {
  const parsed = parse(url);
  if (parsed === undefined) return false;
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
  if (parsed.username !== '' || parsed.password !== '') return false;
  return ['127.0.0.1', 'localhost', '[::1]'].includes(parsed.hostname);
}

// ---- Servers (P2-15, ADR-0018) --------------------------------------------------------------------------------
// A team server takes instance addresses from an admin API, not from its own start-up configuration, so it is
// stricter than stdio: https only, a host under mirakl.net or under a domain the operator named, no IP literals in
// private or special ranges, and only the known authentication hosts for OAuth.

export type MiraklEnvironment = 'production' | 'test' | 'preprod' | 'dev';

export interface ServerUrlPolicy {
  /** Custom instance domains besides `*.mirakl.net`: the domain itself and everything under it are allowed. */
  readonly allowedDomains?: readonly string[];
  /** Allow instance hosts that are IP addresses in private, link-local, unique-local, CGNAT or metadata ranges. */
  readonly allowPrivateAddresses?: boolean;
  /** Tests only: loopback hosts (`localhost`, 127.0.0.0/8, ::1) and plain http for them. */
  readonly testMode?: boolean;
}

/** The token endpoint of the authentication server of an environment (docs/RESEARCH.md §2). */
export function tokenUrlForEnvironment(env: MiraklEnvironment): string {
  switch (env) {
    case 'production':
      return 'https://auth.mirakl.net/oauth/token';
    case 'test':
      return 'https://auth-test.mirakl.net/oauth/token';
    case 'preprod':
      return 'https://auth-preprod.mirakl.net/oauth/token';
    case 'dev':
      return 'https://auth-dev.mirakl.net/oauth/token';
  }
}

/** Servers accept only the known authentication hosts, with the standard path and no port, credentials or query. */
export function serverTokenUrlProblems(tokenUrl: string): string[] {
  const u = parse(tokenUrl);
  if (u === undefined) return ['the OAuth token URL is not a valid URL'];
  const plain = `${u.protocol}//${u.host}${u.pathname}`;
  if (
    u.username === '' &&
    u.password === '' &&
    u.search === '' &&
    u.hash === '' &&
    KNOWN_TOKEN_URLS.includes(plain)
  )
    return [];
  return [
    `the OAuth token URL must be one of the Mirakl authentication servers: ${KNOWN_TOKEN_URLS.join(', ')}`,
  ];
}

/**
 * A domain the operator allows: a lower-case DNS name of at least two labels, as typed (no scheme, port, path,
 * wildcard or trailing dot) and not an IP address. The domain and every name under it are allowed. Returns problems.
 */
export function allowedDomainProblems(domains: readonly string[]): string[] {
  const problems: string[] = [];
  for (const d of domains) {
    if (!DOMAIN_RE.test(d) || /^\d+(?:\.\d+)*$/.test(d.split('.').at(-1) ?? ''))
      problems.push(
        'an allowed instance domain must be a lower-case DNS name such as shop.example.com (no scheme, port, path, wildcard or trailing dot, not an IP address)',
      );
    else if (d === 'mirakl.net' || d.endsWith('.mirakl.net'))
      problems.push('mirakl.net is always allowed; list only other domains');
  }
  return [...new Set(problems)];
}

const DOMAIN_RE = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

/**
 * Why a team server may not call this instance address (empty: it may). Includes the stdio rules (`apiBaseProblems`).
 * Messages never echo the URL; they name the host only where that helps.
 */
export function serverInstanceProblems(apiBase: string, policy: ServerUrlPolicy = {}): string[] {
  const problems = apiBaseProblems(apiBase);
  const u = parse(apiBase);
  if (u === undefined) return problems;
  const out = problems.filter((p) => !p.includes('must use https'));
  const host = u.hostname.toLowerCase().replace(/\.$/, '');
  const loopback = isLoopbackHost(host);
  if (loopback) {
    if (policy.testMode !== true) out.push('loopback addresses are only allowed in test mode');
    else if (u.protocol !== 'https:' && u.protocol !== 'http:') out.push('the instance URL must use https');
    return out;
  }
  if (u.protocol !== 'https:') out.push('the instance URL must use https');
  if (u.port !== '' && u.port !== '443') out.push('the instance URL must not name a port');
  if (isIpHost(host)) {
    // Only a private address a deployment has opted into; a public IP has no name to check against the allow-list.
    if (policy.allowPrivateAddresses !== true)
      out.push('the instance URL must name a host, not an IP address');
    else if (!isPrivateAddress(host))
      out.push('the instance URL must name a host; only private IP addresses are allowed as addresses');
    return out;
  }
  const allowed = policy.allowedDomains ?? [];
  const listed = allowed.some((d) => host === d || host.endsWith(`.${d}`));
  if (!isMiraklHost(host) && !listed)
    out.push(
      `the instance host (${host.slice(0, 80)}) is not under mirakl.net or an allowed domain (MB_ALLOWED_INSTANCE_DOMAINS)`,
    );
  return out;
}

/** The WHATWG parser writes IPv4 in any form as dotted decimal and IPv6 in brackets, so these are exact. */
function isIpHost(host: string): boolean {
  return host.startsWith('[') || /^\d{1,3}(?:\.\d{1,3}){3}$/.test(host);
}

function isLoopbackHost(host: string): boolean {
  if (host === 'localhost' || host.endsWith('.localhost')) return true;
  const v4 = ipv4Octets(host) ?? mappedV4(host);
  if (v4 !== undefined) return v4[0] === 127;
  return host === '[::1]' || host === '::1' || /^\[?(?:0:){7}1\]?$/.test(host);
}

function ipv4Octets(text: string): number[] | undefined {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(text);
  if (m === null) return undefined;
  const o = m.slice(1).map(Number);
  return o.every((n) => n <= 255) ? o : undefined;
}

/** The IPv4 inside `::ffff:a.b.c.d` (the URL parser writes it as `::ffff:7f00:1`) and `::a.b.c.d`-style forms. */
function mappedV4(host: string): number[] | undefined {
  const groups = ipv6Groups(host);
  if (groups === undefined) return undefined;
  const mapped = groups.slice(0, 5).every((g) => g === 0) && groups[5] === 0xffff;
  const compat = groups.slice(0, 6).every((g) => g === 0) && ((groups[6] ?? 0) !== 0 || (groups[7] ?? 0) > 1);
  const nat64 = groups[0] === 0x64 && groups[1] === 0xff9b && groups.slice(2, 6).every((g) => g === 0);
  if (!mapped && !compat && !nat64) return undefined;
  const hi = groups[6] ?? 0;
  const lo = groups[7] ?? 0;
  return [hi >> 8, hi & 255, lo >> 8, lo & 255];
}

/** Eight 16-bit groups of an IPv6 literal (with or without brackets, optional zone, optional embedded IPv4). */
function ipv6Groups(host: string): number[] | undefined {
  let text = host.replace(/^\[|\]$/g, '');
  if (!text.includes(':')) return undefined;
  text = text.split('%')[0] ?? text;
  const tail = /(\d{1,3}(?:\.\d{1,3}){3})$/.exec(text);
  if (tail?.[1] !== undefined) {
    const o = ipv4Octets(tail[1]);
    if (o === undefined) return undefined;
    text = `${text.slice(0, text.length - tail[1].length)}${(((o[0] ?? 0) << 8) | (o[1] ?? 0)).toString(16)}:${(((o[2] ?? 0) << 8) | (o[3] ?? 0)).toString(16)}`;
  }
  const halves = text.split('::');
  if (halves.length > 2) return undefined;
  const parse16 = (part: string): number[] | undefined => {
    if (part === '') return [];
    const out: number[] = [];
    for (const g of part.split(':')) {
      if (!/^[0-9a-f]{1,4}$/i.test(g)) return undefined;
      out.push(Number.parseInt(g, 16));
    }
    return out;
  };
  const head = parse16(halves[0] ?? '');
  if (head === undefined) return undefined;
  if (halves.length === 1) return head.length === 8 ? head : undefined;
  const rest = parse16(halves[1] ?? '');
  if (rest === undefined || head.length + rest.length > 7) return undefined;
  return [...head, ...new Array<number>(8 - head.length - rest.length).fill(0), ...rest];
}

/**
 * True for an IP address that is not a public unicast address: loopback, unspecified, private (10/8, 172.16/12,
 * 192.168/16), link-local (169.254/16, includes cloud metadata 169.254.169.254, and fe80::/10), CGNAT (100.64/10),
 * unique-local (fc00::/7), multicast, reserved, benchmarking and documentation ranges, and IPv4 inside IPv6
 * (mapped, compatible, NAT64). Anything that does not parse as an address returns false: callers pass addresses
 * (URL hosts after parsing, DNS results), and names are judged by the allow-list instead.
 */
export function isPrivateAddress(ip: string): boolean {
  const text = ip.trim().toLowerCase().replace(/\.$/, '');
  const v4 = ipv4Octets(text) ?? mappedV4(text);
  if (v4 !== undefined) return isPrivateV4(v4);
  const g = ipv6Groups(text);
  if (g === undefined) return false;
  const first = g[0] ?? 0;
  if (g.every((x) => x === 0)) return true; // ::
  if (g.slice(0, 7).every((x) => x === 0) && g[7] === 1) return true; // ::1
  if ((first & 0xfe00) === 0xfc00) return true; // fc00::/7 unique local
  if ((first & 0xffc0) === 0xfe80) return true; // fe80::/10 link local
  if ((first & 0xffc0) === 0xfec0) return true; // fec0::/10 site local (deprecated)
  if ((first & 0xff00) === 0xff00) return true; // multicast
  if (first === 0x2001 && g[1] === 0x0db8) return true; // documentation
  if (first === 0x0100 && g.slice(1, 4).every((x) => x === 0)) return true; // discard
  if (first === 0x2002)
    return isPrivateV4([(g[1] ?? 0) >> 8, (g[1] ?? 0) & 255, (g[2] ?? 0) >> 8, (g[2] ?? 0) & 255]); // 6to4
  return false;
}

function isPrivateV4(o: readonly number[]): boolean {
  const [a = 0, b = 0, c = 0] = o;
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 0 && (c === 0 || c === 2)) ||
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) ||
    (a === 198 && b === 51 && c === 100) ||
    (a === 203 && b === 0 && c === 113) ||
    a >= 224
  );
}
