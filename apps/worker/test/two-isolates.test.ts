// SPDX-License-Identifier: Apache-2.0
// Limits hold across isolates (P3-04). Two real isolates, each the bundled Worker entry running as its own Worker in
// workerd (vitest.config.ts: `isolate-a`, `isolate-b`), share one D1 database with this test. Requests alternate between
// them, so a limit that lived in an isolate's memory would be doubled; one that lives in D1 is not.

import { env } from 'cloudflare:workers';
import { beforeAll, describe, expect, it } from 'vitest';
import { addMember, mcpRequestFor, type SeededWorld, seedWorld } from './world.ts';

interface Fetcher {
  fetch(request: Request): Promise<Response>;
}
const isolates: Fetcher[] = [
  (env as unknown as { ISOLATE_A: Fetcher }).ISOLATE_A,
  (env as unknown as { ISOLATE_B: Fetcher }).ISOLATE_B,
];

let world: SeededWorld;
let n = 0;
beforeAll(async () => {
  world = await seedWorld();
});

interface IsolateResponse {
  status: number;
  // biome-ignore lint/suspicious/noExplicitAny: parsed JSON-RPC of a test
  json: any;
  headers: Headers;
}
/** Sends the request to the next isolate in turn. */
async function send(token: string | undefined, body: unknown): Promise<IsolateResponse> {
  if (token === undefined) throw new Error('no token');
  const isolate = isolates[n++ % 2];
  if (isolate === undefined) throw new Error('no isolate');
  const res = await isolate.fetch(mcpRequestFor(world, token, body, n));
  const text = await res.text();
  const data = text.startsWith('{') ? text : (/^data: (.*)$/m.exec(text)?.[1] ?? '{}');
  return { status: res.status, json: JSON.parse(data), headers: res.headers };
}
/**
 * Runs `scenario` with a fresh member's tokens and returns its last (refused) response. The counters are fixed windows
 * of 60 s that open at the first request, so a scenario slower than that sees the window roll over and the limit never
 * trips. Elapsed time is measured from before the first request: under 55 s no roll-over is possible and the caller's
 * assertion must hold; otherwise the run proves nothing and is repeated with a fresh member (new counters).
 */
async function withinOneWindow(
  name: string,
  devices: number,
  scenario: (tokens: string[]) => Promise<IsolateResponse>,
): Promise<IsolateResponse> {
  let last: IsolateResponse | undefined;
  for (let attempt = 1; attempt <= 3; attempt++) {
    const { tokens } = await addMember(world, `${name}${attempt}`, devices);
    const started = Date.now();
    last = await scenario(tokens as string[]);
    if (last.status === 429 || Date.now() - started < 55_000) return last;
  }
  throw new Error(
    'the run was slower than one 60 s window three times in a row; the limit cannot be shown here',
  );
}

const whoami = { method: 'tools/call', params: { name: 'whoami', arguments: { probe: false } } };
const searchOrders = { method: 'tools/call', params: { name: 'search_orders', arguments: { limit: 1 } } };
const toolError = (r: { json: any }) =>
  r.json.result?.isError ? String(r.json.result.content?.[0]?.text) : '';

describe('two isolates, one D1 database', { timeout: 120_000 }, () => {
  it('serves from both isolates (they are separate Workers)', async () => {
    const { tokens } = await addMember(world, 'Warm', 1);
    for (let i = 0; i < 2; i++) {
      const r = await send(tokens[0]!, whoami);
      expect(r.status).toBe(200);
      expect(r.json.result?.isError).not.toBe(true);
    }
  });

  it('holds the per-device limit across isolates', async () => {
    // 120 per minute per device in all, however the requests are spread.
    const refused = await withinOneWindow('Dev', 1, async (tokens) => {
      for (let i = 0; i < 120; i++)
        expect((await send(tokens[0], { method: 'tools/list' })).status).toBe(200);
      return send(tokens[0], { method: 'tools/list' });
    });
    expect(refused.status).toBe(429);
    expect(refused.json.error.code).toBe('MB_RATE_LIMITED');
    expect(JSON.stringify(refused.json)).toContain('device');
  });

  it('holds the per-person limit across devices and isolates', async () => {
    // 3 devices x 100 = 300, the person's whole minute; each device stays under its own 120.
    const refused = await withinOneWindow('Pat', 3, async (tokens) => {
      for (let i = 0; i < 300; i++)
        expect((await send(tokens[i % 3], { method: 'tools/list' })).status, `request ${i}`).toBe(200);
      return send(tokens[0], { method: 'tools/list' });
    });
    expect(refused.status).toBe(429);
    expect(JSON.stringify(refused.json)).toContain('person');
  });

  it('shares the per-credential pacing window and each person’s share of it', async () => {
    // search_orders: 60 requests per minute for the credential, at most half (30) for one person.
    const a = await addMember(world, 'Ana', 1);
    const b = await addMember(world, 'Ben', 1);
    for (let i = 0; i < 30; i++) {
      const r = await send(a.tokens[0]!, searchOrders);
      expect(toolError(r), `Ana ${i}`).toBe('');
    }
    const share = await send(a.tokens[0]!, searchOrders);
    expect(toolError(share)).toContain('MB_RATE_LIMITED');
    expect(toolError(share)).toContain('your share');
    for (let i = 0; i < 30; i++) {
      const r = await send(b.tokens[0]!, searchOrders);
      expect(toolError(r), `Ben ${i}`).toBe('');
    }
    // The credential's window is now used up: the next request of anybody is held back, from either isolate.
    const c = await addMember(world, 'Cy', 1);
    for (let i = 0; i < 2; i++)
      expect(toolError(await send(c.tokens[0]!, searchOrders))).toContain('shared limit');
  });

  it('keeps the per-credential concurrency cap across isolates', async () => {
    // Both isolates run with MB_CONCURRENCY=2; the fake instance takes 600 ms per request.
    const { tokens } = await addMember(world, 'Con', 3);
    const db = (env as unknown as { DB: { prepare(s: string): { first(): Promise<{ n: number } | null> } } })
      .DB;
    await Promise.all(Array.from({ length: 6 }, (_, i) => send(tokens[i % 3]!, whoami))); // no upstream: warm
    const calls = Array.from({ length: 6 }, (_, i) =>
      send(tokens[i % 3]!, { method: 'tools/call', params: { name: 'list_shops', arguments: { limit: 1 } } }),
    );
    let peak = 0;
    for (let t = 0; t < 8; t++) {
      await new Promise((r) => setTimeout(r, 100));
      const row = await db
        .prepare(
          "SELECT COUNT(*) AS n FROM limit_leases WHERE key LIKE 'cc:%' AND expires_at > " + Date.now(),
        )
        .first();
      peak = Math.max(peak, Number(row?.n ?? 0));
    }
    await Promise.all(calls);
    expect(peak).toBeGreaterThan(0);
    expect(peak).toBeLessThanOrEqual(2);
  });
});
