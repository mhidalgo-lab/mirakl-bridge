// SPDX-License-Identifier: Apache-2.0
// The Cloudflare Worker (Phase 3): the same Hono app as `mirakl-bridge serve`, on D1 (ADR-0012, ADR-0019). `fetch`
// boots the isolate once (boot.ts) and hands the request to the app; `scheduled` runs the housekeeping jobs.
import { bootRuntime, IsolateBoot } from './boot.ts';
import { edgeThrottle } from './edge.ts';
import type { WorkerEnv } from './env.ts';

export { CredentialLimiter } from './limiter.ts';

import { runScheduled } from './scheduled.ts';

/** The part of the platform's ExecutionContext the Worker uses. */
export interface WorkerContext {
  waitUntil(promise: Promise<unknown>): void;
}

/** One per isolate: module state holds the completed boot only (boot.ts). */
const isolate = new IsolateBoot((env) => bootRuntime(env));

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
      headers: {
        'content-type': 'application/json; charset=utf-8',
        'retry-after': String(seconds),
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
      },
    },
  );
}

export default {
  async fetch(request: Request, env: WorkerEnv, ctx: WorkerContext): Promise<Response> {
    // Before the boot and before any D1 query: a request refused at the edge costs no database work.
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
