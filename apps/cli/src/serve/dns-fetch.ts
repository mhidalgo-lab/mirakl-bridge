// SPDX-License-Identifier: Apache-2.0
// DNS re-check before every outbound request of `serve` (THREAT_MODEL T19). The instance URL is checked when it is
// stored and again at boot, but a name can change what it points to afterwards (DNS rebinding). So a request to a host
// that is not an IP literal resolves it first (all addresses, cached briefly) and is refused when any address is private,
// unless MB_ALLOW_PRIVATE_ADDRESSES. Redirects are still never followed (`outboundFetch`). Residual risk, documented:
// the resolver lookup here and the connection `fetch` makes are two lookups, so a name that answers differently
// within the cache window can still slip through; a firewall that blocks private ranges from this host closes it.
import { lookup } from 'node:dns/promises';
import {
  ErrorCode,
  type FetchLike,
  isPrivateAddress,
  type Logger,
  MbError,
  outboundFetch,
} from '@mirakl-bridge/core';

export const DNS_CACHE_MS = 60_000;
const MAX_CACHED_HOSTS = 512;

export type Resolver = (hostname: string) => Promise<string[]>;

export async function resolveAll(hostname: string): Promise<string[]> {
  return (await lookup(hostname, { all: true })).map((a) => a.address);
}

export interface DnsFetchOptions {
  readonly allowPrivateAddresses: boolean;
  /** Test mode against a loopback or overridden endpoint: nothing leaves the machine, so nothing to check. */
  readonly skip?: (hostname: string) => boolean;
  readonly resolve?: Resolver;
  readonly now?: () => number;
  readonly logger?: Logger;
  readonly inner?: FetchLike;
}

export function dnsCheckedFetch(options: DnsFetchOptions): FetchLike {
  const resolve = options.resolve ?? resolveAll;
  const now = options.now ?? Date.now;
  const inner = options.inner ?? outboundFetch;
  const cache = new Map<string, { until: number; allowed: boolean }>();

  const refuse = (cause?: unknown): never => {
    throw new MbError(
      ErrorCode.UpstreamRejected,
      'The request was refused: the instance host does not resolve to a public address.',
      {
        hint: 'The host name resolves to a private address, or could not be resolved. Check the instance URL and this server’s DNS (MB_ALLOW_PRIVATE_ADDRESSES allows private addresses).',
        ...(cause === undefined ? {} : { cause }),
      },
    );
  };

  return async (url, init) => {
    if (options.allowPrivateAddresses) return inner(url, init);
    let host: string;
    try {
      host = new URL(url).hostname.replace(/^\[|\]$/g, '').toLowerCase();
    } catch {
      return inner(url, init); // the caller's own URL checks refuse it
    }
    if (options.skip?.(host) === true) return inner(url, init);
    if (/^[\d.]+$/.test(host) || host.includes(':')) return inner(url, init); // a literal: judged by the URL policy
    const t = now();
    let entry = cache.get(host);
    if (entry === undefined || entry.until <= t) {
      let allowed = false;
      let failure: unknown;
      try {
        const addresses = await resolve(host);
        allowed = addresses.length > 0 && !addresses.some((a) => isPrivateAddress(a));
      } catch (error) {
        failure = error;
      }
      if (failure !== undefined) {
        options.logger?.warn('outbound host could not be resolved', { host });
        return refuse(failure);
      }
      if (cache.size >= MAX_CACHED_HOSTS) cache.clear();
      entry = { until: t + DNS_CACHE_MS, allowed };
      cache.set(host, entry);
    }
    if (!entry.allowed) {
      options.logger?.warn('outbound request refused: host resolves to a private address', { host });
      return refuse();
    }
    return inner(url, init);
  };
}
