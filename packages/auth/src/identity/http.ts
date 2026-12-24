// SPDX-License-Identifier: Apache-2.0
// The identity fetch (ADR-0022, AGENTS.md rule 7): the one outbound path of sign-in. https only (a loopback http
// provider only in test mode), only to the hosts of the enabled providers, no redirects followed, a 10 s timeout, and
// the answer capped at 1 MiB before anything parses it. A host hook may refuse private addresses (`serve`). Failures
// become `idp_unavailable` without the response body (it may echo codes or secrets back).
import type { FetchLike } from '@mirakl-bridge/core';
import { IdentityError, type IdentityFailureReason } from './errors.ts';

/** Per call. */
export const IDP_TIMEOUT_MS = 10_000;
/** Largest answer read (discovery documents and key sets are a few KiB). */
export const IDP_MAX_RESPONSE_BYTES: number = 1024 * 1024;

export interface IdentityHttpOptions {
  /** The raw outbound fetch (the platform's, or a test's). */
  readonly fetch: FetchLike;
  /** `MB_TEST_MODE`: an `http:` URL to a loopback host is allowed. */
  readonly allowLoopbackHttp: boolean;
  /** Hosts (`host[:port]`, lower-case) that may be called. More are added by `allowHost` (OIDC discovery). */
  readonly hosts: Iterable<string>;
  /** Host hook: whether the host resolves to a private address (on `serve`, the instance hook). */
  readonly resolvesToPrivate?: (hostname: string) => Promise<boolean>;
  readonly timeoutMs?: number;
  readonly maxBytes?: number;
}

export interface IdentityHttp {
  /** The checked fetch; the Response it returns has an already-capped body. */
  fetch(url: string, init?: RequestInit): Promise<Response>;
  /** Adds a host to the allow-list (a discovery document names the endpoints of a generic OIDC provider). */
  allowHost(host: string): void;
}

export const isLoopbackHostname = (hostname: string): boolean =>
  hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]' || hostname === '::1';

/** The body as bytes, refusing (`idp_unavailable`) more than `max` without reading further. */
async function readCapped(res: Response, max: number): Promise<Uint8Array> {
  const declared = res.headers.get('content-length');
  if (declared !== null && Number(declared) > max) {
    await res.body?.cancel().catch(() => undefined);
    throw new IdentityError('idp_unavailable', 'identity provider response is too large', 'too_large');
  }
  if (res.body === null) return new Uint8Array(0);
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => undefined);
      throw new IdentityError('idp_unavailable', 'identity provider response is too large', 'too_large');
    }
    chunks.push(value);
  }
  const all = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    all.set(c, at);
    at += c.byteLength;
  }
  return all;
}

export function createIdentityHttp(options: IdentityHttpOptions): IdentityHttp {
  const hosts = new Set<string>([...options.hosts].map((h) => h.toLowerCase()));
  const timeoutMs = options.timeoutMs ?? IDP_TIMEOUT_MS;
  const maxBytes = options.maxBytes ?? IDP_MAX_RESPONSE_BYTES;
  const unavailable = (what: string, reason: IdentityFailureReason = 'blocked'): IdentityError =>
    new IdentityError('idp_unavailable', `identity provider ${what}`, reason);

  return {
    allowHost: (host) => {
      hosts.add(host.toLowerCase());
    },
    async fetch(url, init = {}) {
      let u: URL;
      try {
        u = new URL(url);
      } catch {
        throw unavailable('address is not a URL');
      }
      const loopback = isLoopbackHostname(u.hostname);
      const secure =
        u.protocol === 'https:' || (u.protocol === 'http:' && options.allowLoopbackHttp && loopback);
      if (!secure || u.username !== '' || u.password !== '') throw unavailable('address is not allowed');
      if (!hosts.has(u.host.toLowerCase())) throw unavailable('host is not one of the configured providers');
      if (options.resolvesToPrivate !== undefined) {
        let priv: boolean;
        try {
          priv = await options.resolvesToPrivate(u.hostname.replace(/^\[|\]$/g, ''));
        } catch {
          throw unavailable('host could not be checked');
        }
        if (priv) throw unavailable('host resolves to a private address');
      }
      const timeout = AbortSignal.timeout(timeoutMs);
      const signal = init.signal ? AbortSignal.any([init.signal, timeout]) : timeout;
      let res: Response;
      try {
        res = await options.fetch(u.href, { ...init, redirect: 'manual', signal });
      } catch {
        throw unavailable('is unreachable', timeout.aborted ? 'timeout' : 'unreachable');
      }
      if (res.status >= 300 && res.status < 400) {
        await res.body?.cancel().catch(() => undefined);
        throw unavailable('answered with a redirect', 'redirect');
      }
      let bytes: Uint8Array;
      try {
        bytes = await readCapped(res, maxBytes);
      } catch (error) {
        if (error instanceof IdentityError) throw error;
        throw unavailable('response could not be read', timeout.aborted ? 'timeout' : 'unreachable');
      }
      const empty = res.status === 204 || res.status === 205 || res.status === 304;
      return new Response(empty ? null : (bytes as Uint8Array<ArrayBuffer>), {
        status: res.status,
        statusText: res.statusText,
        headers: res.headers,
      });
    },
  };
}

export interface IdpResponse {
  readonly status: number;
  readonly body: unknown;
}

/**
 * Calls an endpoint and parses its JSON answer. Any status is returned (callers decide what an error status means);
 * network errors, timeouts, redirects, oversized and non-JSON bodies throw `idp_unavailable`.
 */
export async function idpJson(
  http: IdentityHttp,
  url: string,
  init: RequestInit = {},
  what = 'identity provider',
): Promise<IdpResponse> {
  const res = await http.fetch(url, init).catch((error: unknown) => {
    if (error instanceof IdentityError) throw error;
    throw new IdentityError('idp_unavailable', `${what} is unreachable`);
  });
  let text: string;
  try {
    text = await res.text();
  } catch {
    throw new IdentityError('idp_unavailable', `${what} response could not be read`);
  }
  let body: unknown;
  try {
    body = text === '' ? null : JSON.parse(text);
  } catch {
    throw new IdentityError('idp_unavailable', `${what} did not answer JSON`);
  }
  return { status: res.status, body };
}

export const asRecord = (v: unknown): Record<string, unknown> | null =>
  typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null;

/** An absolute https URL (or http to a loopback host when `allowLoopbackHttp`), without credentials or fragment. */
export function checkEndpoint(value: unknown, allowLoopbackHttp: boolean): URL | null {
  if (typeof value !== 'string' || value.length > 2048) return null;
  let u: URL;
  try {
    u = new URL(value);
  } catch {
    return null;
  }
  if (u.username !== '' || u.password !== '' || u.hash !== '') return null;
  if (u.protocol === 'https:') return u;
  if (u.protocol === 'http:' && allowLoopbackHttp && isLoopbackHostname(u.hostname)) return u;
  return null;
}
