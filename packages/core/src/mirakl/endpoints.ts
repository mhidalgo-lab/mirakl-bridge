// SPDX-License-Identifier: Apache-2.0
// Where requests may go (ADR-0007, THREAT_MODEL T3). Every Mirakl customer has its own instance address, so the API
// host is configuration, not a fixed list: it must be https, without credentials, query or fragment, and it is chosen
// once at startup, never from a request. Redirects are never followed (outbound.ts). The OAuth token endpoint is
// stricter: an https host under mirakl.net, because the client secret is sent there.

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
  const path = u.pathname.replace(/\/+$/, '');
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
