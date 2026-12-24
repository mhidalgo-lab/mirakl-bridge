// SPDX-License-Identifier: Apache-2.0
// The Cloudflare Worker (Phase 3): the same Hono app as `mirakl-bridge serve`, on D1 (ADR-0012, ADR-0019). `fetch`
// boots the isolate once (boot.ts) and hands the request to the app; `scheduled` runs the housekeeping jobs.
import { createLogger, systemClock } from '@mirakl-bridge/core';
import { createLineThrottle, suppressedField } from '@mirakl-bridge/http-app';
import { bootRuntime, IsolateBoot } from './boot.ts';
import { edgeThrottle } from './edge.ts';
import type { WorkerEnv } from './env.ts';
import { OWN_ANSWER_HEADERS } from './headers.ts';

export { CredentialLimiter } from './limiter.ts';

import { runScheduled } from './scheduled.ts';

/** The part of the platform's ExecutionContext the Worker uses. */
export interface WorkerContext {
  waitUntil(promise: Promise<unknown>): void;
}

/** One per isolate: module state holds the completed boot only (boot.ts). */
const isolate = new IsolateBoot((env) => bootRuntime(env));

/** A time and a count: one line a minute per isolate, however many requests come over http. */
const plainHttpLine = createLineThrottle(systemClock);

function sayPlainHttp(): void {
  const held = plainHttpLine('plain-http');
  if (held === undefined) return;
  // Before the boot, so the default logger. Nothing of the request: no URL, header or address.
  createLogger().warn(
    'request refused: plain http while MB_PUBLIC_URL is https. Turn on Always Use HTTPS for the zone; a token sent over http must be revoked.',
    { event: 'plain-http', ...suppressedField(held) },
  );
}

/** Answer while the isolate cannot serve: no detail for the client, the reason is in the Worker's log. */
export function notReady(retryAfterMs: number): Response {
  const seconds = Math.max(1, Math.ceil(retryAfterMs / 1000));
  return new Response(
    JSON.stringify({
      error: {
        code: 'MB_SERVER_BUSY',
        message: 'The server is starting or is not configured correctly.',
        hint: 'Try again shortly. If it keeps happening, the administrator should read the Worker logs.',
      },
    }),
    {
      status: 503,
      headers: { ...OWN_ANSWER_HEADERS, 'retry-after': String(seconds) },
    },
  );
}

/**
 * A plain-http request to a server published over https is refused, never served: the platform terminates TLS but
 * passes plain requests on unless the zone redirects them, and a token sent that way has already crossed the network
 * in clear, so the client must see an error (ASVS 12.2.1, 4.1.2). `serve` cannot tell behind its proxy.
 */
export function plainHttpRefusal(request: Request, env: WorkerEnv): Response | undefined {
  const published = env['MB_PUBLIC_URL'];
  if (typeof published !== 'string' || !published.trim().toLowerCase().startsWith('https:')) return undefined;
  if (new URL(request.url).protocol !== 'http:') return undefined;
  return new Response(
    JSON.stringify({
      error: {
        code: 'MB_HOST_REFUSED',
        message: 'This server only answers over https.',
        hint: 'Use the https address. A token sent over http should be revoked and replaced.',
      },
    }),
    {
      status: 421,
      headers: OWN_ANSWER_HEADERS,
    },
  );
}

export default {
  async fetch(request: Request, env: WorkerEnv, ctx: WorkerContext): Promise<Response> {
    // Before the boot and before any D1 query: a request refused at the edge costs no database work.
    const plain = plainHttpRefusal(request, env);
    if (plain !== undefined) {
      sayPlainHttp();
      return plain;
    }
    const throttled = await edgeThrottle(request, env);
    if (throttled !== undefined) return throttled;
    const boot = await isolate.get(env);
    if (!boot.ok) return notReady(boot.retryAfterMs);
    return boot.runtime.app.fetch(request, env, ctx);
  },

  async scheduled(
    controller: { readonly cron: string; readonly scheduledTime: number },
    env: WorkerEnv,
  ): Promise<void> {
    const boot = await isolate.get(env);
    if (!boot.ok)
      throw new Error('scheduled job skipped: the Worker could not boot (see the boot error in the log)');
    await runScheduled(boot.runtime, controller);
  },
};
