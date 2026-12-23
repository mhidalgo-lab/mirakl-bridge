// SPDX-License-Identifier: Apache-2.0
// Property: whatever bytes a signed-in client posts to the MCP route, the answer is a protocol answer or a 4xx, a body
// that is not one JSON-RPC message reaches neither the SDK's tools nor Mirakl, and nothing is a 500 (THREAT_MODEL T20).
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { fuzz, fuzzTimeout, hostileText } from '../../core/test/fuzz.ts';
import { harness } from './helpers.ts';

const method = fc.constantFrom(
  'tools/call',
  'tools/list',
  'prompts/get',
  'prompts/list',
  'completion/complete',
  'resources/read',
  'resources/list',
  'initialize',
  'server/discover',
  'tasks/get',
  'ping',
  'no/such',
);
const tool = fc.constantFrom(
  'whoami',
  'search_orders',
  'get_order',
  'get_offer',
  'list_shops',
  'confirm_order_shipment',
  'no_such_tool',
  '__proto__',
);
const json = fc.jsonValue({ maxDepth: 3 });
const params = fc.oneof(
  json,
  fc.record(
    {
      name: fc.oneof(tool, json),
      arguments: json,
      _meta: json,
      uri: fc.oneof(json, hostileText()),
      ref: json,
      argument: json,
      cursor: json,
      taskId: json,
      protocolVersion: json,
      capabilities: json,
    },
    { requiredKeys: [] },
  ),
);
const message = fc.record(
  {
    jsonrpc: fc.constantFrom('2.0', '2.0', '2.0', '1.0'),
    id: fc.oneof(fc.nat(), json),
    method: fc.oneof(method, method, json),
    params,
    result: json,
  },
  { requiredKeys: [] },
);
/** A call that would reach Mirakl if it were run, so that accepting what it is wrapped in shows. */
const call = fc.record({
  jsonrpc: fc.constant('2.0'),
  id: fc.nat(),
  method: fc.constant('tools/call'),
  params: fc.constant({ name: 'search_orders', arguments: {} }),
});
const body = fc.oneof(
  { arbitrary: fc.array(call, { minLength: 1, maxLength: 3 }).map((m) => JSON.stringify(m)), weight: 1 },
  { arbitrary: message.map((m) => JSON.stringify(m)), weight: 6 },
  { arbitrary: json.map((v) => JSON.stringify(v)), weight: 2 },
  { arbitrary: fc.array(message, { maxLength: 3 }).map((m) => JSON.stringify(m)), weight: 1 },
  {
    arbitrary: fc
      .tuple(fc.constantFrom('', '\ufeff', ' ', '\0'), hostileText(), message)
      .map(([a, b, m]) => `${a}${b}${JSON.stringify(m)}`),
    weight: 1,
  },
  { arbitrary: fc.string({ unit: 'binary', maxLength: 200 }), weight: 1 },
  { arbitrary: fc.constant(`${'['.repeat(30_000)}${']'.repeat(30_000)}`), weight: 1 },
);
const headers = fc.record(
  {
    'content-type': fc.constantFrom('application/json', 'text/plain', 'application/json; charset=utf-16'),
    accept: fc.constantFrom('application/json, text/event-stream', '*/*', 'text/html'),
    'mcp-protocol-version': fc.constantFrom('2025-06-18', '2026-07-28', '1999-01-01'),
    'mcp-method': method,
    'mcp-name': tool,
    'mcp-session-id': fc.constantFrom('x', '../..'),
  },
  { requiredKeys: [] },
);

const isJson = (text: string): { ok: boolean; value?: unknown } => {
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch {
    return { ok: false };
  }
};

describe('fuzz: the body of the MCP route', () => {
  it(
    'answers without a server error, and sends nothing for what is not one JSON-RPC message',
    async () => {
      const unlimited = 1_000_000;
      const h = await harness({
        config: {
          rateLimits: {
            perUserPerMinute: unlimited,
            perDevicePerMinute: unlimited,
            perAdminPerMinute: unlimited,
            authFailuresPerMinute: unlimited,
          },
        },
      });
      const s = await h.seed({ slug: 'harbor-lane' });
      await fc.assert(
        fc.asyncProperty(body, headers, async (text, extra) => {
          const before = h.fake.requests.length;
          const res = await h.request(`/w/${s.slug}/mcp`, {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              accept: 'application/json, text/event-stream',
              ...(extra as Record<string, string>),
              authorization: `Bearer ${s.token}`,
            },
            body: text,
          });
          const answer = await res.text();
          expect(res.status, answer).toBeLessThan(500);
          expect(answer).not.toMatch(/\n\s+at |MB_INTERNAL/);
          const parsed = isJson(new TextDecoder().decode(new TextEncoder().encode(text)));
          const one =
            parsed.ok &&
            parsed.value !== null &&
            typeof parsed.value === 'object' &&
            !Array.isArray(parsed.value);
          if (!one) {
            expect(res.status).toBeGreaterThanOrEqual(400);
            expect(h.fake.requests.length).toBe(before);
          }
        }),
        // A batch of calls that would reach Mirakl is always tried, whatever the seed.
        {
          ...fuzz(150),
          examples: [
            [
              JSON.stringify(
                [1, 2].map((id) => ({
                  jsonrpc: '2.0',
                  id,
                  method: 'tools/call',
                  params: { name: 'search_orders', arguments: {} },
                })),
              ),
              {},
            ],
          ],
        },
      );
      expect(h.logs.join('\n')).not.toContain(s.token);
    },
    fuzzTimeout,
  );
});
