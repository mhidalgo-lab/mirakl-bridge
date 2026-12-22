// SPDX-License-Identifier: Apache-2.0
// `/catalogue/mcp` (ADR-0032): the public, unauthenticated tool catalogue for registries and directories. Mounted only
// with `MB_PUBLIC_CATALOGUE=true`. It never reads storage, the keyring, a credential or a header that carries one: a
// request is answered from the release's definitions alone. Anything that is not a list is refused here, before the
// SDK sees it.

import { CATALOGUE_METHODS, createCatalogueServerFactory, TtlCache } from '@mirakl-bridge/core';
import { createMcpHandler } from '@modelcontextprotocol/server';
import type { Context, Next } from 'hono';
import type { AppDeps } from './deps.ts';
import { errorResponse, retryAfterSeconds } from './http.ts';
import type { AppVariables } from './mcp.ts';
import { capResponse, clientBucket } from './security.ts';

export const CATALOGUE_PATH = '/catalogue/mcp';
export const CATALOGUE_MAX_BODY_BYTES = 16 * 1024;
export const CATALOGUE_LIMITS = {
  /** Requests per client address per minute. */
  perAddressPerMinute: 60,
  /** Requests per process (Node) or isolate (Worker) per minute, all addresses together. */
  totalPerMinute: 600,
} as const;

const MAX_RESPONSE_BYTES = 1_048_576;
const WINDOW_MS = 60_000;
/** Methods that would run or read something: they get the refusal that says how to connect. */
const CALLS: ReadonlySet<string> = new Set([
  'tools/call',
  'prompts/get',
  'resources/read',
  'resources/subscribe',
  'completion/complete',
  'subscriptions/listen',
]);

const CALL_REFUSAL =
  "This is the public tool catalogue: nothing can be called here. To call tools, ask this server's administrator for a device token and connect to a workspace endpoint, /w/<workspace>/mcp.";

function rpcError(status: number, id: string | number | null, code: number, message: string): Response {
  return new Response(JSON.stringify({ jsonrpc: '2.0', id, error: { code, message } }), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });
}

/**
 * Fixed-window counters in memory: a database query per anonymous request would let a stranger spend the deployment's
 * database allowance. They are per process or isolate; the Worker's edge throttle (ADR-0020) runs before them.
 */
function createLimiter(clock: AppDeps['clock']) {
  const addresses = new TtlCache<{ count: number; resetAt: number }>({
    max: 5_000,
    ttlMs: WINDOW_MS,
    clock,
  });
  let total = { count: 0, resetAt: 0 };
  return (bucket: string | undefined): number | undefined => {
    const now = clock.now();
    if (bucket !== undefined) {
      let own = addresses.get(bucket);
      if (own === undefined) {
        own = { count: 0, resetAt: now + WINDOW_MS };
        addresses.set(bucket, own);
      }
      if (own.count >= CATALOGUE_LIMITS.perAddressPerMinute) return own.resetAt;
      own.count += 1;
    }
    if (total.resetAt <= now) total = { count: 0, resetAt: now + WINDOW_MS };
    if (total.count >= CATALOGUE_LIMITS.totalPerMinute) return total.resetAt;
    total.count += 1;
    return undefined;
  };
}

/** Runs before anything reads the body, so every request counts, an oversized one included. */
export function catalogueRateLimit(deps: AppDeps) {
  const limit = createLimiter(deps.clock);
  return async (c: Context<{ Variables: AppVariables }>, next: Next): Promise<Response | void> => {
    const resetAt = limit(clientBucket(deps.clientAddress?.(c.req.raw, c.env)));
    if (resetAt === undefined) return next();
    const wait = retryAfterSeconds(resetAt, deps.clock.now());
    return errorResponse(429, 'MB_RATE_LIMITED', 'Too many requests to the public catalogue.', {
      hint: `Wait ${wait} s and try again.`,
      headers: { 'retry-after': String(wait) },
      fields: { retryAfterSeconds: wait },
    });
  };
}

export function catalogueRoute(deps: AppDeps) {
  const handler = createMcpHandler(createCatalogueServerFactory(), {
    onerror: (error) => deps.logger.debug('catalogue handler error', { error }),
    maxRequestBodySize: CATALOGUE_MAX_BODY_BYTES,
  });

  return async (c: Context<{ Variables: AppVariables }>): Promise<Response> => {
    const req = c.req.raw;
    if (req.method !== 'POST')
      return errorResponse(405, 'MB_INPUT_INVALID', 'This endpoint takes POST requests only.', {
        headers: { allow: 'POST' },
      });
    if (!/^application\/json\s*(;|$)/i.test(req.headers.get('content-type') ?? ''))
      return rpcError(415, null, -32000, 'Unsupported Media Type: Content-Type must be application/json');

    // As on the workspace endpoints: parsed once here, batches refused, and only the parsed value goes on.
    const rawBody = await req.text();
    let message: unknown;
    try {
      message = JSON.parse(rawBody);
    } catch {
      return rpcError(400, null, -32700, 'Parse error: the request body is not valid JSON');
    }
    if (Array.isArray(message))
      return rpcError(400, null, -32600, 'Send one JSON-RPC message per request: batches are not accepted.');
    const { method, id } = (message ?? {}) as { method?: unknown; id?: unknown };
    if (typeof method !== 'string') return rpcError(400, null, -32600, 'Invalid request.');
    // A notification expects no answer and there is nothing it could change here.
    if (id === undefined) return new Response(null, { status: 202 });
    const echoed = typeof id === 'string' || typeof id === 'number' ? id : null;
    if (CALLS.has(method)) return rpcError(200, echoed, -32000, CALL_REFUSAL);
    if (!CATALOGUE_METHODS.has(method)) return rpcError(200, echoed, -32601, 'Method not found');

    // Only protocol headers go on: no authorization, key or cookie the caller may have sent.
    const headers = new Headers();
    for (const [name, value] of req.headers)
      if (name === 'content-type' || name === 'accept' || name.startsWith('mcp-')) headers.set(name, value);
    const forwarded = new Request(req.url, {
      method: 'POST',
      headers,
      signal: c.get('signal'),
      body: rawBody,
    });
    return capResponse(
      await handler.fetch(forwarded, { parsedBody: message }),
      MAX_RESPONSE_BYTES,
      c.get('signal'),
    );
  };
}
