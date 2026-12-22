// SPDX-License-Identifier: Apache-2.0
// The public tool catalogue (ADR-0032, T70, T71): no credential in, no call out, no storage, nothing about the
// deployment.

import {
  CORE_TOOLS,
  catalogueTools,
  DEFAULT_GROUPS,
  DEFAULT_SERVER_INFO,
  ToolRegistry,
} from '@mirakl-bridge/core';
import { openSqliteStorage } from '@mirakl-bridge/storage-sqlite';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { describe, expect, it } from 'vitest';
import { CATALOGUE_LIMITS, CATALOGUE_MAX_BODY_BYTES } from '../src/catalogue.ts';
import { type Harness, harness, PUBLIC_URL, rpc, WRITES_ON } from './helpers.ts';

const PATH = '/catalogue/mcp';
const on = (options: Parameters<typeof harness>[0] = {}) =>
  harness({ ...options, config: { publicCatalogue: true, ...options.config } });

const post = (h: Harness, body: unknown, headers: Record<string, string> = {}) =>
  h.request(PATH, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      ...headers,
    },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });

async function connect(h: Harness, era: 'legacy' | 'modern'): Promise<Client> {
  const transport = new StreamableHTTPClientTransport(new URL(`${PUBLIC_URL}${PATH}`), {
    fetch: (input, init) =>
      Promise.resolve(h.app.request(input instanceof Request ? input : String(input), init)),
  });
  const client = new Client(
    { name: 'indexer', version: '0.0.0' },
    (era === 'modern' ? { versionNegotiation: { mode: 'auto' } } : {}) as ConstructorParameters<
      typeof Client
    >[1],
  );
  await client.connect(transport);
  return client;
}

/** Counts every storage method call. */
function counted<T extends object>(target: T, calls: string[], path: string): T {
  return new Proxy(target, {
    get(obj, key) {
      const value = Reflect.get(obj, key) as unknown;
      const name = `${path}.${String(key)}`;
      if (typeof value === 'function')
        return (...args: unknown[]) => {
          calls.push(name);
          return (value as (...a: unknown[]) => unknown).apply(obj, args);
        };
      return value !== null && typeof value === 'object' ? counted(value, calls, name) : value;
    },
  });
}

describe('the public catalogue and the release', () => {
  it.each(['legacy', 'modern'] as const)('does not tell the release version (%s)', async (era) => {
    const h = await on();
    const client = await connect(h, era);
    expect(client.getServerVersion()).toMatchObject({ name: 'mirakl-bridge', version: 'catalogue' });
    const lists = [await client.listTools(), await client.listPrompts(), await client.listResources()];
    expect(JSON.stringify(lists)).not.toContain(DEFAULT_SERVER_INFO.version);
    await client.close();
  });
});

describe('the public catalogue, off by default', () => {
  it('answers exactly like an unknown path', async () => {
    const h = await harness();
    for (const method of ['POST', 'GET']) {
      const init = {
        method,
        ...(method === 'POST'
          ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(rpc('tools/list')) }
          : {}),
      };
      const res = await h.request(PATH, init);
      const unknown = await h.request('/nothing-here', init);
      expect(res.status).toBe(404);
      expect(await res.text()).toBe(await unknown.text());
      expect([...res.headers]).toEqual([...unknown.headers]);
    }
  });
});

describe.each(['legacy', 'modern'] as const)('the public catalogue, %s era', (era) => {
  it('lists the default read tools without a credential, as a workspace would describe them', async () => {
    const h = await on();
    const client = await connect(h, era);
    const tools = (await client.listTools()).tools;
    const names = tools.map((t) => t.name);
    expect(names).toEqual(catalogueTools().map((t) => t.name));
    expect(names).toContain('whoami');
    expect(names).toContain('list_shops'); // both roles
    expect(names).not.toContain('list_accounting_documents');
    for (const tool of CORE_TOOLS.filter((t) => t.kind !== 'read')) expect(names).not.toContain(tool.name);

    const seeded = await h.seed();
    const member = await h.connect(seeded, era);
    for (const served of (await member.listTools()).tools)
      expect(tools.find((t) => t.name === served.name)).toEqual(served);
    const prompts = (await client.listPrompts()).prompts;
    for (const served of (await member.listPrompts()).prompts)
      expect(prompts.find((p) => p.name === served.name)).toEqual(served);
    expect((await client.listResources()).resources.map((r) => r.uri)).toContain(
      'mirakl-bridge://reference/orders',
    );
    expect((await client.listResourceTemplates()).resourceTemplates).toEqual([]);
    await client.close();
    await member.close();
  });

  it('refuses every call and says how to connect', async () => {
    const h = await on();
    const client = await connect(h, era);
    for (const tool of CORE_TOOLS)
      await expect(client.callTool({ name: tool.name, arguments: {} })).rejects.toThrow(
        /nothing can be called here.*device token.*\/w\/<workspace>\/mcp/,
      );
    await expect(client.getPrompt({ name: 'investigate-order', arguments: {} })).rejects.toThrow(
      /nothing can be called here/,
    );
    await expect(client.readResource({ uri: 'mirakl-bridge://reference/orders' })).rejects.toThrow(
      /nothing can be called here/,
    );
    expect(h.fake.requests).toHaveLength(0);
    await client.close();
  });
});

describe('the public catalogue holds nothing', () => {
  it('reaches neither Mirakl nor storage, even when a credential is sent, and says nothing of the deployment', async () => {
    const calls: string[] = [];
    const h = await on({ storage: counted(openSqliteStorage(':memory:'), calls, 'storage') });
    const seeded = await h.seed({ slug: 'secret-workspace' });
    calls.length = 0;
    const headers = {
      authorization: `Bearer ${seeded.token}`,
      'x-mirakl-authorization': 'harbor-key',
      cookie: 'mb_session=x',
    };
    let all = '';
    for (const method of [
      'initialize',
      'server/discover',
      'ping',
      'tools/list',
      'prompts/list',
      'resources/list',
      'resources/templates/list',
      'tools/call',
      'prompts/get',
      'resources/read',
      'completion/complete',
      'subscriptions/listen',
      'logging/setLevel',
    ]) {
      const params =
        method === 'initialize'
          ? { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'x', version: '1' } }
          : { name: 'search_orders', arguments: {} };
      const res = await post(h, rpc(method, params), headers);
      all += await res.text();
    }
    expect(calls).toEqual([]);
    expect(h.fake.requests).toHaveLength(0);
    for (const text of ['secret-workspace', 'mcp.example.test', 'harbor-lane.mirakl', seeded.token])
      expect(all).not.toContain(text);
  });

  it('refuses batches, unparsed bodies and what is not a request', async () => {
    const h = await on();
    const batch = await post(h, [rpc('tools/list'), rpc('tools/call', { name: 'whoami' }, 2)]);
    expect(batch.status).toBe(400);
    expect(await batch.text()).toContain('batches are not accepted');
    const bad = await post(h, '{"jsonrpc":');
    expect(bad.status).toBe(400);
    expect(await bad.text()).toContain('-32700');
    for (const body of ['null', '"tools/list"', '{"jsonrpc":"2.0","id":1,"result":{}}'])
      expect((await post(h, body)).status).toBe(400);
    const note = await post(h, { jsonrpc: '2.0', method: 'tools/call', params: { name: 'whoami' } });
    expect(note.status).toBe(202);
    expect((await post(h, rpc('tools/list'), { 'content-type': 'text/plain' })).status).toBe(415);
    for (const method of ['GET', 'DELETE']) {
      const res = await h.request(PATH, { method });
      expect(res.status).toBe(405);
      expect(res.headers.get('allow')).toBe('POST');
    }
    const large = await post(h, rpc('tools/list', { cursor: 'x'.repeat(CATALOGUE_MAX_BODY_BYTES) }));
    expect(large.status).toBe(413);
    expect(h.fake.requests).toHaveLength(0);
  });

  it('keeps the Host and Origin checks and the security headers', async () => {
    const h = await on();
    const origin = await post(h, rpc('tools/list'), { origin: 'https://other.example.test' });
    expect(origin.status).toBe(403);
    const host = await h.request(`https://other.example.test${PATH}`, { method: 'POST' });
    expect(host.status).toBe(421);
    const res = await post(h, rpc('tools/list'));
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
  });

  it('marks its lists as cacheable for everyone in the modern protocol', async () => {
    const h = await on();
    const version = '2026-07-28';
    const res = await post(
      h,
      rpc('tools/list', {
        _meta: {
          'io.modelcontextprotocol/protocolVersion': version,
          'io.modelcontextprotocol/clientInfo': { name: 'x', version: '1' },
          'io.modelcontextprotocol/clientCapabilities': {},
        },
      }),
      { 'mcp-protocol-version': version, 'mcp-method': 'tools/list' },
    );
    const text = await res.text();
    expect(text).toContain('"cacheScope":"public"');
    expect(text).toContain('"ttlMs":3600000');
  });
});

describe('the public catalogue is rate limited in memory', () => {
  it('limits one address, then everyone together, and recovers', async () => {
    let address = '203.0.113.1';
    const h = await on({ clientAddress: () => address });
    const ping = () => post(h, rpc('ping'));
    for (let i = 0; i < CATALOGUE_LIMITS.perAddressPerMinute; i++) expect((await ping()).status).toBe(200);
    const limited = await ping();
    expect(limited.status).toBe(429);
    expect(limited.headers.get('retry-after')).toBe('60');
    address = '203.0.113.2';
    expect((await ping()).status).toBe(200);
    // No usable address: only the shared total applies.
    address = '127.0.0.1';
    const left = CATALOGUE_LIMITS.totalPerMinute - CATALOGUE_LIMITS.perAddressPerMinute - 1;
    for (let i = 0; i < left; i++) expect((await ping()).status).toBe(200);
    expect((await ping()).status).toBe(429);
    h.clock.advance(60_000);
    expect((await ping()).status).toBe(200);
  });
});

describe('the public catalogue reads no more body than it accepts', () => {
  /** A chunked body: no content-length, pulled piece by piece. */
  function chunked(total: number) {
    const chunk = new Uint8Array(1024).fill(32);
    const read = { bytes: 0 };
    const body = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          if (read.bytes >= total) return controller.close();
          read.bytes += chunk.byteLength;
          controller.enqueue(chunk);
        },
      },
      { highWaterMark: 0 },
    );
    return { read, body };
  }

  const send = (h: Harness, body: ReadableStream<Uint8Array>) =>
    h.request(PATH, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'transfer-encoding': 'chunked' },
      body,
      duplex: 'half',
    } as RequestInit);

  it('stops a chunked oversized body at its own cap, counts it, and then reads nothing', async () => {
    const h = await on({ clientAddress: () => '203.0.113.9' });
    for (let i = 0; i < CATALOGUE_LIMITS.perAddressPerMinute; i++) {
      const { read, body } = chunked(1_000_000);
      expect((await send(h, body)).status).toBe(413);
      expect(read.bytes).toBeLessThanOrEqual(CATALOGUE_MAX_BODY_BYTES + 1024);
    }
    const { read, body } = chunked(1_000_000);
    expect((await send(h, body)).status).toBe(429);
    expect(read.bytes).toBe(0);
  });
});

describe('the public catalogue depends on no deployment setting', () => {
  it('lists the same tools whatever the writes, budget and limits', async () => {
    const h = await on({ config: { writes: WRITES_ON }, limits: { callBudget: 1, maxRows: 1 } });
    const client = await connect(h, 'modern');
    expect((await client.listTools()).tools.map((t) => t.name)).toEqual(catalogueTools().map((t) => t.name));
    const registry = new ToolRegistry();
    for (const tool of CORE_TOOLS) registry.register(tool);
    expect(catalogueTools()).toEqual(registry.select({ groups: DEFAULT_GROUPS }));
    await client.close();
  });
});
