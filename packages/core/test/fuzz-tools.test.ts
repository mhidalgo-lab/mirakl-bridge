// SPDX-License-Identifier: Apache-2.0
// Property: whatever JSON a client sends to any tool, the call ends in a result or a typed refusal (never MB_INTERNAL,
// never a crash), arguments the schema refuses send nothing to Mirakl, and every request stays under the API base
// (THREAT_MODEL T3, T6). Tools and their argument names come from the registry, so new ones are covered.
import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  buildMcpServer,
  CORE_TOOLS,
  ERROR_META_KEY,
  inputJsonSchema,
  MemoryWriteApprovals,
  silentLogger,
  systemClock,
  type ToolDefinition,
  webCryptoRandom,
} from '../src/index.ts';
import { fuzz, fuzzTimeout, hostileText } from './fuzz.ts';
import {
  FAKE_API_BASE,
  FakeMirakl,
  operatorConnection,
  sellerConnection,
  testContext,
} from './harness/index.ts';

type Schema = {
  type?: string;
  enum?: unknown[];
  const?: unknown;
  items?: Schema;
  properties?: Record<string, Schema>;
  anyOf?: Schema[];
};

const KNOWN = [
  'ORD-1001',
  'ORD-1001-A',
  'ORD-1001-A-1',
  'a1f0c3e2-0001-4b7a-9c11-000000000001',
  'OUTDOOR',
  '2026-11-01',
  '2026-11-30T23:59:59Z',
  'default',
  'seller',
  'Lumen Home Goods',
  'https://carrier.example/t',
];

/** A value that usually has the advertised type, so calls get past validation and reach the handler. */
function like(schema: Schema | undefined, depth = 0): fc.Arbitrary<unknown> {
  if (schema === undefined || depth > 3) return fc.jsonValue();
  if (schema.const !== undefined) return fc.constant(schema.const);
  if (schema.enum !== undefined) return fc.constantFrom(...schema.enum);
  if (schema.anyOf !== undefined) return fc.oneof(...schema.anyOf.map((s) => like(s, depth + 1)));
  switch (schema.type) {
    case 'string':
      return fc.oneof(fc.constantFrom(...KNOWN), hostileText());
    case 'integer':
    case 'number':
      return fc.oneof(fc.constantFrom(1, 2001, 3001, 5002), fc.integer(), fc.double({ noNaN: true }));
    case 'boolean':
      return fc.boolean();
    case 'array':
      return fc.array(like(schema.items, depth + 1), { maxLength: 3 });
    case 'object':
      return fc.record(
        Object.fromEntries(Object.entries(schema.properties ?? {}).map(([k, s]) => [k, like(s, depth + 1)])),
        { requiredKeys: [] },
      );
    default:
      return fc.jsonValue();
  }
}

/** An argument object: mostly plausible values under declared names, sometimes anything at all. */
function argumentsOf(def: ToolDefinition): fc.Arbitrary<Record<string, unknown>> {
  const properties = (inputJsonSchema(def) as Schema).properties ?? {};
  const mostly = (s: Schema) =>
    fc.oneof({ arbitrary: like(s), weight: 6 }, { arbitrary: fc.jsonValue({ maxDepth: 2 }), weight: 1 });
  const declared = fc.record(Object.fromEntries(Object.entries(properties).map(([k, s]) => [k, mostly(s)])), {
    requiredKeys: [],
  });
  return fc.oneof(
    { arbitrary: declared as fc.Arbitrary<Record<string, unknown>>, weight: 8 },
    {
      arbitrary: fc
        .tuple(declared, fc.dictionary(hostileText(4), fc.jsonValue({ maxDepth: 2 })))
        .map(([a, b]) => ({ ...a, ...b }) as Record<string, unknown>),
      weight: 1,
    },
    { arbitrary: fc.object({ maxDepth: 2 }) as fc.Arbitrary<Record<string, unknown>>, weight: 1 },
  );
}

async function server() {
  const fake = new FakeMirakl();
  const approvals = new MemoryWriteApprovals({
    clock: systemClock,
    random: webCryptoRandom,
    logger: silentLogger,
  });
  const mcp = buildMcpServer({
    tools: CORE_TOOLS,
    contextFor: () => ({
      ...testContext({
        fetch: fake.fetch,
        connections: [
          { ...operatorConnection(), writes: true, customerData: true, accounting: true },
          { ...sellerConnection(), writes: true },
        ],
      }),
      writes: approvals,
    }),
  });
  const [c, s] = InMemoryTransport.createLinkedPair();
  await mcp.connect(s);
  const client = new Client({ name: 'fuzz', version: '0.0.0' });
  await client.connect(c);
  return { fake, client };
}

describe('fuzz: every tool with arbitrary arguments', () => {
  it.each(CORE_TOOLS.map((t) => [t.name, t] as const))(
    '%s: the schema never throws',
    (_name, def) => {
      fc.assert(
        fc.property(fc.anything(), (input) => {
          expect(() => def.inputSchema.safeParse(input)).not.toThrow();
        }),
        fuzz(60),
      );
    },
    fuzzTimeout,
  );

  it.each(CORE_TOOLS.map((t) => [t.name, t] as const))(
    '%s: a result or a typed refusal, and nothing sent when the schema refuses',
    async (_name, def) => {
      const { fake, client } = await server();
      await fc.assert(
        fc.asyncProperty(argumentsOf(def), async (raw) => {
          // What the server receives is what survives JSON.
          const args = JSON.parse(
            JSON.stringify(raw, (_k, v) => (typeof v === 'bigint' ? String(v) : v)) ?? '{}',
          );
          const accepted = def.inputSchema.safeParse(args).success;
          const before = fake.requests.length;
          const r = (await client.callTool({ name: def.name, arguments: args })) as {
            isError?: boolean;
            resultType?: string;
            _meta?: Record<string, unknown>;
          };
          const code = (r._meta?.[ERROR_META_KEY] as { code?: string } | undefined)?.code;
          if (r.isError === true) {
            expect(code).toMatch(/^MB_[A-Z_]+$/);
            expect(code).not.toBe('MB_INTERNAL');
          }
          if (!accepted) {
            expect(code).toBe('MB_INPUT_INVALID');
            expect(fake.requests.length).toBe(before);
          }
          for (const sent of fake.requests.slice(before)) {
            expect(sent.path).not.toMatch(/\.\.|\/\/|[\r\n]/);
          }
        }),
        fuzz(30),
      );
      // Every request of the run left for the configured instance and nowhere else.
      for (const sent of fake.requests) expect(sent.url.startsWith(`${FAKE_API_BASE}/`), sent.url).toBe(true);
    },
    fuzzTimeout,
  );
});
