// SPDX-License-Identifier: Apache-2.0
// Reports each outbound Mirakl request to the call's recorder (ADR-0029). Only the operation code, the method, the
// status and two times are read: never the URL, a header or a body.
import type { ToolContext } from '../context.ts';
import type { FetchLike } from '../outbound.ts';

/** `fetch` that records one upstream request. With no recorder on the context it is the given fetch, unchanged. */
export function recordedFetch(fetch: FetchLike, ctx: ToolContext, operation: string): FetchLike {
  const recorder = ctx.telemetry;
  if (recorder === undefined) return fetch;
  return async (url, init) => {
    const startedAt = ctx.clock.now();
    let status: number | undefined;
    try {
      const response = await fetch(url, init);
      status = response.status;
      return response;
    } finally {
      recorder.upstream({
        operation,
        method: init.method ?? 'GET',
        ...(status === undefined ? {} : { status }),
        startedAt,
        endedAt: ctx.clock.now(),
      });
    }
  };
}
