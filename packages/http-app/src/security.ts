// SPDX-License-Identifier: Apache-2.0
// Host and Origin checks (DNS-rebinding defence, L-205) and security headers derived from the public URL (P2-06).
import { HttpCode } from './codes.ts';
import { errorResponse } from './http.ts';

export interface PublicUrl {
  readonly origin: string;
  readonly host: string;
  readonly protocol: 'http:' | 'https:';
}

export function parsePublicUrl(text: string): PublicUrl {
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw new Error('publicUrl must be an absolute http or https URL.');
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:')
    throw new Error('publicUrl must be an absolute http or https URL.');
  return { origin: url.origin, host: url.host, protocol: url.protocol };
}

/** A Host header as `host[:port]` with the default port of the public URL's scheme dropped; undefined when malformed. */
function normalisedHost(header: string, protocol: string): string | undefined {
  if (!/^[A-Za-z0-9.:[\]-]{1,255}$/.test(header)) return undefined;
  try {
    return new URL(`${protocol}//${header}`).host;
  } catch {
    return undefined;
  }
}

/** A refusal when the Host header or an Origin header is not the public one; undefined when the request may go on. */
export function checkHostAndOrigin(
  pub: PublicUrl,
  hostHeader: string | undefined,
  origin: string | null,
): Response | undefined {
  if (hostHeader === undefined || normalisedHost(hostHeader, pub.protocol) !== pub.host)
    return errorResponse(421, HttpCode.HostRefused, 'This server does not answer for that host name.', {
      hint: 'Use the address the administrator published for this server.',
    });
  if (origin !== null && origin !== pub.origin)
    return errorResponse(403, HttpCode.OriginRefused, 'Requests from that origin are not accepted.', {
      hint: 'This server is not meant to be called from a web page of another site.',
    });
  return undefined;
}

/**
 * The answer to a request a trusted proxy says came over plain http (ADR-0038): an error, never a redirect, on every
 * path. A redirect would hide a client that sends its token in clear, and would loop when the proxy reports http for
 * https requests. Same status and code as the Worker's own refusal.
 */
export function plainHttpRefusal(): Response {
  return errorResponse(421, HttpCode.HostRefused, 'This server only answers over https.', {
    hint: 'Use the https address; a token sent over http should be revoked and replaced. If you did use https, tell the administrator: the reverse proxy reports http in X-Forwarded-Proto and must send the scheme the client used.',
  });
}

const CSP = "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";

/**
 * Sets the headers every response carries, on the response itself (Hono would merge the old headers back over a
 * replacement). HSTS only when the public URL is https. Returns a copy only for a response whose headers are
 * immutable.
 */
export function withSecurityHeaders(res: Response, pub: PublicUrl, asset = false): Response {
  const apply = (headers: Headers) => {
    headers.delete('server');
    headers.delete('x-powered-by');
    headers.set('x-content-type-options', 'nosniff');
    // A route may choose a stricter-or-equal policy of its own (the panel: same-origin, see panel/http.ts).
    if (!headers.has('referrer-policy')) headers.set('referrer-policy', 'no-referrer');
    // Immutable panel assets keep their long cache; everything else is never stored.
    if (!(asset && headers.has('cache-control'))) headers.set('cache-control', 'no-store');
    if (pub.protocol === 'https:')
      headers.set('strict-transport-security', 'max-age=31536000; includeSubDomains');
    else headers.delete('strict-transport-security');
    // A route that needs a looser policy (the bootstrap page) sets its own; everything else gets the closed one, the
    // MCP routes included (OWASP ASVS 3.4.6 asks for frame-ancestors on every response).
    if (!headers.has('content-security-policy')) headers.set('content-security-policy', CSP);
    headers.set('x-frame-options', 'DENY');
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

/**
 * Reads the whole answer, at most `max` bytes, and returns it as one body; larger answers become 502 and none of them
 * is sent. Server-sent-event answers are read too: this server is stateless and sends no progress, so a call's answer
 * is one event and the end of the stream; a stream that never ends is cut by the request time limit (`signal`).
 */
export async function capResponse(res: Response, max: number, signal: AbortSignal): Promise<Response> {
  if (res.body === null) return res;
  const reader = res.body.getReader();
  const stop = () => void reader.cancel().catch(() => undefined);
  signal.addEventListener('abort', stop, { once: true });
  const parts: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > max) {
        await reader.cancel();
        return errorResponse(
          502,
          HttpCode.ResponseTooLarge,
          'The answer was larger than this server allows.',
          {
            hint: 'Ask for fewer rows or a narrower question.',
          },
        );
      }
      parts.push(value);
    }
  } finally {
    signal.removeEventListener('abort', stop);
  }
  const body = new Uint8Array(size);
  let at = 0;
  for (const p of parts) {
    body.set(p, at);
    at += p.byteLength;
  }
  return new Response(body, { status: res.status, statusText: res.statusText, headers: res.headers });
}

/** Expands an IPv6 text address to its eight 16-bit groups; undefined when it is not one. */
function ipv6Groups(text: string): number[] | undefined {
  let t = text;
  const zone = t.indexOf('%');
  if (zone >= 0) t = t.slice(0, zone);
  // A dotted IPv4 tail (::ffff:1.2.3.4) is two groups.
  const dotted = /^(.*:)(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(t);
  if (dotted) {
    const o = [dotted[2], dotted[3], dotted[4], dotted[5]].map(Number);
    if (o.some((n) => n > 255)) return undefined;
    t = `${dotted[1]}${((o[0] ?? 0) * 256 + (o[1] ?? 0)).toString(16)}:${((o[2] ?? 0) * 256 + (o[3] ?? 0)).toString(16)}`;
  }
  const halves = t.split('::');
  if (halves.length > 2) return undefined;
  const parse = (s: string): number[] | undefined => {
    if (s === '') return [];
    const out: number[] = [];
    for (const g of s.split(':')) {
      if (!/^[0-9a-fA-F]{1,4}$/.test(g)) return undefined;
      out.push(Number.parseInt(g, 16));
    }
    return out;
  };
  const head = parse(halves[0] ?? '');
  const tail = halves.length === 2 ? parse(halves[1] ?? '') : [];
  if (head === undefined || tail === undefined) return undefined;
  if (halves.length === 1) return head.length === 8 ? head : undefined;
  const missing = 8 - head.length - tail.length;
  return missing < 1 ? undefined : [...head, ...new Array<number>(missing).fill(0), ...tail];
}

function isNonClientV4(o: readonly number[]): boolean {
  const [a = 0, b = 0] = o;
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 100 && b >= 64 && b <= 127)
  );
}

/**
 * The key the authentication-failure limit uses for a client address (ADR-0018), or undefined when the address is
 * not one a lock-out may be keyed on: missing, unparseable, loopback, private, link-local or unspecified. Those are
 * what a host reports when it sits behind a proxy it does not know (every client would share the proxy's address),
 * so such requests are never blocked, only their audit rows are throttled. IPv4 is kept whole; IPv6 is bucketed by
 * its /64 prefix, which is what one subscriber (and one attacker) controls; IPv4-mapped IPv6 counts as IPv4.
 */
export function clientBucket(address: string | undefined): string | undefined {
  if (address === undefined) return undefined;
  let text = address.trim();
  if (text.startsWith('[') && text.endsWith(']')) text = text.slice(1, -1);
  if (text === '' || text.length > 64) return undefined;
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(text);
  if (v4) {
    const o = v4.slice(1).map(Number);
    if (o.some((n) => n > 255) || isNonClientV4(o)) return undefined;
    return o.join('.');
  }
  const g = ipv6Groups(text);
  if (g === undefined) return undefined;
  const mapped = g.slice(0, 5).every((x) => x === 0) && g[5] === 0xffff;
  if (mapped) {
    const o = [(g[6] ?? 0) >> 8, (g[6] ?? 0) & 255, (g[7] ?? 0) >> 8, (g[7] ?? 0) & 255];
    return isNonClientV4(o) ? undefined : o.join('.');
  }
  const first = g[0] ?? 0;
  const unspecifiedOrLoopback = g.slice(0, 7).every((x) => x === 0) && (g[7] === 0 || g[7] === 1);
  if (unspecifiedOrLoopback || (first & 0xfe00) === 0xfc00 || (first & 0xffc0) === 0xfe80) return undefined;
  return `${g
    .slice(0, 4)
    .map((x) => x.toString(16))
    .join(':')}::/64`;
}

/**
 * The key of the admin and panel failed-sign-in limit. A public address counts as in `clientBucket`. A private address
 * also counts, one by one: the host gives one only when it can tell its clients apart (`serve`: a trusted proxy's
 * `X-Forwarded-For`, or a direct connection once proxies are configured), so a LAN deployment keeps its limit. Loopback,
 * unspecified and unknown addresses are never blocked: everyone would share them.
 */
export function failureBucket(address: string | undefined): string | undefined {
  const bucket = clientBucket(address);
  if (bucket !== undefined || address === undefined) return bucket;
  const text = address.trim().toLowerCase();
  if (!/^[0-9a-f.:]{2,45}$/.test(text)) return undefined;
  const local = /^(::ffff:)?127\./.test(text) || text === '0.0.0.0' || /^[0:]+1?$/.test(text);
  return local ? undefined : text;
}
