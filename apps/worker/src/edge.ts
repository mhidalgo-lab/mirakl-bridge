// SPDX-License-Identifier: Apache-2.0
// Optional pre-authentication throttle (P3-04, ADR-0020): the Workers Rate Limiting binding `EDGE_RATE_LIMIT`, keyed by
// the client address Cloudflare reports (IPv6 by /64). It runs before the isolate boots and before anything touches D1, so a flood of
// unauthenticated requests costs no D1 query, row or CPU beyond this check. Off unless the binding exists.
//
// The binding is local to one Cloudflare location, eventually consistent and permissive by design: it protects the
// free D1 allowance from floods, it is not the accounting that limits people (those limits live in D1). When the
// binding itself fails, the request goes on: every limit that matters is still enforced behind it.

import { clientBucket } from '@mirakl-bridge/http-app';

/** The part of the Workers Rate Limiting binding the Worker uses. */
export interface RateLimitBinding {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}

export const EDGE_BINDING = 'EDGE_RATE_LIMIT';

function isBinding(value: unknown): value is RateLimitBinding {
  return (
    typeof value === 'object' && value !== null && typeof (value as { limit?: unknown }).limit === 'function'
  );
}

/** Seconds a refused client is told to wait: the shorter of the two periods the binding allows. */
const RETRY_AFTER_SECONDS = 10;

function refusal(): Response {
  return new Response(
    JSON.stringify({
      error: {
        code: 'MB_RATE_LIMITED',
        message: 'Too many requests from this address.',
        hint: `Wait ${RETRY_AFTER_SECONDS} s and try again.`,
      },
    }),
    {
      status: 429,
      headers: {
        'content-type': 'application/json; charset=utf-8',
        'retry-after': String(RETRY_AFTER_SECONDS),
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
      },
    },
  );
}

/**
 * A 429 when the address is over the edge limit; `undefined` to go on. Does nothing without the binding or without
 * a client address (a shared key would let one client throttle everyone).
 */
export async function edgeThrottle(
  request: Request,
  env: Readonly<Record<string, unknown>>,
  log: (message: string) => void = (m) => console.error(m),
): Promise<Response | undefined> {
  const binding = env[EDGE_BINDING];
  if (!isBinding(binding)) return undefined;
  // The same bucket as the authentication-failure limit: an IPv6 client counts by its /64 (what one subscriber controls,
  // so rotating addresses inside it gains nothing); loopback, private or missing addresses are shared by everyone and
  // never throttled.
  const bucket = clientBucket(request.headers.get('cf-connecting-ip') ?? undefined);
  if (bucket === undefined) return undefined;
  try {
    const { success } = await binding.limit({ key: bucket });
    return success ? undefined : refusal();
  } catch {
    log(JSON.stringify({ level: 'warn', msg: 'edge rate limit binding failed; continuing without it' }));
    return undefined;
  }
}
