// SPDX-License-Identifier: Apache-2.0
// The client-metadata fetch (ADR-0023, AGENTS.md rule 7): the sibling of the identity fetch for Client ID Metadata
// Documents. https only (loopback http in test mode), refused before any request when the host is not allowed, no
// redirects, a 5 s timeout over the whole exchange, a 16 KiB cap enforced before anything parses, JSON only, and an
// optional private-address hook. Failures are codes; neither the response text nor the URL's query ever reaches an
// error or a log (a hostile client controls both).
import type { FetchLike } from '@mirakl-bridge/core';
import { cimdHost, clientHostAllowed, isCimdClientId } from './client-id.ts';
import {
  type ClientMetadata,
  type ClientMetadataErrorCode,
  validateClientMetadataDocument,
} from './client-metadata.ts';

export const CLIENT_FETCH_TIMEOUT_MS: number = 5000;
export const CLIENT_FETCH_MAX_BYTES: number = 16 * 1024;
export const CLIENT_CACHE_MIN_MS: number = 5 * 60_000;
export const CLIENT_CACHE_MAX_MS: number = 24 * 60 * 60_000;
export const CLIENT_CACHE_DEFAULT_MS: number = 60 * 60_000;

export type ClientFetchErrorCode =
  | 'invalid_client_id'
  | 'host_not_allowed'
  | 'private_address'
  | 'unreachable'
  | 'timeout'
  | 'redirected'
  | 'bad_status'
  | 'too_large'
  | 'bad_content_type'
  | 'invalid_json'
  | ClientMetadataErrorCode;

export type ClientFetchResult =
  | {
      readonly ok: true;
      readonly value: ClientMetadata<'none'>;
      readonly fetchedAt: number;
      readonly staleAt: number;
    }
  | { readonly ok: false; readonly code: ClientFetchErrorCode };

export interface ClientMetadataFetchOptions {
  readonly fetch: FetchLike;
  /** `MB_TEST_MODE`: `http://127.0.0.1:<port>/...` identifiers are accepted. */
  readonly testMode: boolean;
  /** Host hook: whether the host resolves to a private address (on `serve`, the instance hook). */
  readonly resolvesToPrivate?: (hostname: string) => Promise<boolean>;
  /** Parsed `MB_OAUTH_CLIENT_HOSTS` (see `parseClientHostPatterns`); none means any host. */
  readonly allowedHosts?: readonly string[];
  readonly timeoutMs?: number;
  readonly maxBytes?: number;
}

export interface ClientMetadataFetch {
  fetchDocument(clientId: string, now: number): Promise<ClientFetchResult>;
}

/** How long a fetched document may be reused: its `Cache-Control: max-age` bounded to 5 minutes..24 hours. */
export function clientCacheTtlMs(cacheControl: string | null): number {
  if (cacheControl === null) return CLIENT_CACHE_DEFAULT_MS;
  let maxAge: number | undefined;
  for (const part of cacheControl.toLowerCase().split(',')) {
    const d = part.trim();
    if (d === 'no-store' || d === 'no-cache') return CLIENT_CACHE_MIN_MS;
    const m = /^max-age\s*=\s*"?([0-9]{1,12})"?$/.exec(d);
    if (m && maxAge === undefined) maxAge = Number(m[1]);
  }
  if (maxAge === undefined) return CLIENT_CACHE_DEFAULT_MS;
  return Math.min(CLIENT_CACHE_MAX_MS, Math.max(CLIENT_CACHE_MIN_MS, maxAge * 1000));
}

const JSON_TYPE = /^application\/(?:[a-z0-9!#$&^_.+-]+\+)?json\s*(?:;|$)/i;

class Failure extends Error {
  readonly code: ClientFetchErrorCode;
  constructor(code: ClientFetchErrorCode) {
    super(code);
    this.code = code;
  }
}

async function readCapped(res: Response, max: number): Promise<Uint8Array> {
  const declared = res.headers.get('content-length');
  if (declared !== null && /^[0-9]+$/.test(declared.trim()) && Number(declared) > max) {
    await res.body?.cancel().catch(() => undefined);
    throw new Failure('too_large');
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
      throw new Failure('too_large');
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

export function createClientMetadataFetch(options: ClientMetadataFetchOptions): ClientMetadataFetch {
  const timeoutMs = options.timeoutMs ?? CLIENT_FETCH_TIMEOUT_MS;
  const maxBytes = options.maxBytes ?? CLIENT_FETCH_MAX_BYTES;
  const allowedHosts = options.allowedHosts ?? [];

  async function run(clientId: string, controller: AbortController, now: number): Promise<ClientFetchResult> {
    if (!isCimdClientId(clientId, { testMode: options.testMode })) throw new Failure('invalid_client_id');
    const host = cimdHost(clientId);
    if (host === undefined) throw new Failure('invalid_client_id');
    if (!clientHostAllowed(host, allowedHosts)) throw new Failure('host_not_allowed');
    if (options.resolvesToPrivate !== undefined) {
      let priv: boolean;
      try {
        priv = await options.resolvesToPrivate(host);
      } catch {
        throw new Failure('unreachable');
      }
      if (priv) throw new Failure('private_address');
    }
    let res: Response;
    try {
      res = await options.fetch(clientId, {
        method: 'GET',
        headers: { accept: 'application/json' },
        redirect: 'manual',
        credentials: 'omit',
        signal: controller.signal,
      });
    } catch {
      throw new Failure(controller.signal.aborted ? 'timeout' : 'unreachable');
    }
    if (res.status >= 300 && res.status < 400) {
      await res.body?.cancel().catch(() => undefined);
      throw new Failure('redirected');
    }
    if (res.status !== 200) {
      await res.body?.cancel().catch(() => undefined);
      throw new Failure('bad_status');
    }
    if (!JSON_TYPE.test(res.headers.get('content-type') ?? '')) {
      await res.body?.cancel().catch(() => undefined);
      throw new Failure('bad_content_type');
    }
    let bytes: Uint8Array;
    try {
      bytes = await readCapped(res, maxBytes);
    } catch (error) {
      if (error instanceof Failure) throw error;
      throw new Failure(controller.signal.aborted ? 'timeout' : 'unreachable');
    }
    let json: unknown;
    try {
      json = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    } catch {
      throw new Failure('invalid_json');
    }
    const checked = validateClientMetadataDocument(json, clientId, { testMode: options.testMode });
    if (!checked.ok) return checked;
    return {
      ok: true,
      value: checked.value,
      fetchedAt: now,
      staleAt: now + clientCacheTtlMs(res.headers.get('cache-control')),
    };
  }

  return {
    async fetchDocument(clientId, now) {
      const controller = new AbortController();
      let timer: ReturnType<typeof setTimeout> | undefined;
      // The timer covers the whole exchange, body included, even for a fetch that ignores its signal.
      const timedOut = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          controller.abort();
          reject(new Failure('timeout'));
        }, timeoutMs);
      });
      try {
        return await Promise.race([run(clientId, controller, now), timedOut]);
      } catch (error) {
        if (error instanceof Failure) return { ok: false, code: error.code };
        return { ok: false, code: 'unreachable' };
      } finally {
        clearTimeout(timer);
      }
    },
  };
}
