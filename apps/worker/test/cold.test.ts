// SPDX-License-Identifier: Apache-2.0
// A cold isolate under concurrency (P3-01): the first thing this file does is send several requests at once through the
// Worker's own `fetch` export, each in its own request context, on an empty D1 database. They race through the boot
// (including the migrations) and through D1; none may wait on a promise another request made (workerd refuses I/O
// across request contexts). Then concurrent tool calls go to Mirakl through the same isolate.
import { env, exports } from 'cloudflare:workers';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { FakeMirakl } from '../../../packages/core/test/harness/index.ts';
import { emptyD1 } from './d1-shim.ts';
import { mcpRequest, PUBLIC_URL, rpcResult, seedWorld } from './world.ts';

const self = (exports as unknown as { default: { fetch(r: Request): Promise<Response> } }).default;
type Db = { prepare(s: string): { all(): Promise<{ results: unknown[] }> } };

afterAll(() => vi.restoreAllMocks());

describe('cold isolate', () => {
  it('boots once under concurrent first requests, migrating an empty database', async () => {
    await emptyD1();
    const unknownToken = `mbd_${'Q'.repeat(43)}`;
    const requests = [
      ...Array.from({ length: 4 }, () => new Request(`${PUBLIC_URL}/healthz`)),
      ...Array.from(
        { length: 4 },
        () =>
          new Request(`${PUBLIC_URL}/w/harbor-lane/mcp`, {
            method: 'POST',
            headers: { authorization: `Bearer ${unknownToken}`, 'content-type': 'application/json' },
            body: '{"jsonrpc":"2.0","id":1,"method":"tools/list"}',
          }),
      ),
    ];
    const responses = await Promise.all(requests.map((r) => self.fetch(r)));
    expect(responses.map((r) => r.status)).toEqual([200, 200, 200, 200, 401, 401, 401, 401]);
    // The tables exist again: a boot in this file ran the migrations (the app itself never migrates).
    const tables = await (env as unknown as { DB: Db }).DB.prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'users'",
    ).all();
    expect(tables.results).toHaveLength(1);
  });

  it('serves concurrent tool calls that reach Mirakl and write limits and audit rows', async () => {
    const world = await seedWorld();
    const fake = new FakeMirakl();
    const real = globalThis.fetch;
    vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
      const url = input instanceof Request ? input.url : String(input);
      return url.startsWith('https://harbor-lane.mirakl.net/')
        ? fake.fetch(url, init ?? {})
        : real(input, init);
    });
    const calls = await Promise.all(
      Array.from({ length: 3 }, (_, i) =>
        self.fetch(
          mcpRequest(
            world,
            { method: 'tools/call', params: { name: 'search_orders', arguments: { limit: 1 } } },
            i + 1,
          ),
        ),
      ),
    );
    for (const res of calls) {
      expect(res.status).toBe(200);
      const msg = await rpcResult(res);
      expect((msg.result as { isError?: boolean }).isError).not.toBe(true);
    }
    const audit = await world.storage.audit.list({ workspaceId: world.workspaceId, limit: 10 });
    expect(audit.items.filter((a) => a.action === 'search_orders')).toHaveLength(3);
  });
});
