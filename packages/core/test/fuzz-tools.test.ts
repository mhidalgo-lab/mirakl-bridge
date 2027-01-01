// SPDX-License-Identifier: Apache-2.0
// Property: whatever JSON a client sends to any tool, starting from arguments it accepts and changing one field, the call ends in a result or a typed refusal (never MB_INTERNAL,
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
import { expectOutput } from './harness/output-schema.ts';
import { VALID_CALLS } from './harness/valid-calls.ts';

type Args = Record<string, unknown>;

const HIDDEN = ['\u00ad', '\u200b', '\u2800', '\u3164', '\u{e0041}', '\ufe0f'];

/** A value for one field that is wrong in one of the ways a model or injected text gets it wrong. */
const hostileValue = (valid: unknown): fc.Arbitrary<unknown> => {
  const spoiled =
    typeof valid === 'string'
      ? fc
          .tuple(fc.oneof(hostileText(4), fc.constantFrom(...HIDDEN, ',', '\n', '/../', '%2f')), fc.boolean())
          .map(([piece, front]) => (front ? `${piece}${valid}` : `${valid}${piece}`))
      : typeof valid === 'number'
        ? fc.oneof(fc.constantFrom(0, -1, 1.5, 1e21), fc.integer())
        : Array.isArray(valid)
          ? fc.oneof(
              fc.constant([]),
              fc.constant(Array.from({ length: 101 }, () => valid[0])),
              hostileText(4).map((t) => [...valid, t]),
            )
          : fc.boolean();
  return fc.oneof(spoiled, hostileText(), fc.jsonValue({ maxDepth: 2 }), fc.constant(undefined));
};

/** `value` with one place inside it changed: a field, or a field of an object or an item of a list inside it. */
function oneChange(value: unknown, depth = 0): fc.Arbitrary<unknown> {
  const whole = hostileValue(value);
  if (depth > 2 || value === null || typeof value !== 'object') return whole;
  const keys = Object.keys(value);
  const inner = fc.constantFrom(...keys).chain((key) =>
    oneChange((value as Args)[key], depth + 1).map((changed) => {
      if (Array.isArray(value)) return value.map((v, i) => (String(i) === key ? changed : v));
      return { ...(value as Args), [key]: changed };
    }),
  );
  return depth === 0 ? inner : fc.oneof(whole, inner);
}

/** One accepted call of the tool with one thing changed: a field, or a field nobody declared. */
function changedCall(def: ToolDefinition): fc.Arbitrary<unknown> {
  const declared = Object.keys((inputJsonSchema(def) as { properties?: Args }).properties ?? {});
  return fc.constantFrom(...(VALID_CALLS[def.name] ?? [{}])).chain((valid) => {
    // Fields this call leaves out are changed too.
    const all: Args = { ...Object.fromEntries(declared.map((k) => [k, ''])), ...valid };
    const sparse = (v: unknown) =>
      Object.fromEntries(Object.entries(v as Args).filter(([k, x]) => x !== '' || k in valid));
    return fc.oneof(
      { arbitrary: oneChange(all).map(sparse), weight: 12 },
      {
        arbitrary: fc
          .tuple(hostileText(4), fc.jsonValue({ maxDepth: 2 }))
          .map(([k, v]) => ({ ...valid, [k]: v })),
        weight: 1,
      },
    );
  });
}

async function server() {
  const fake = new FakeMirakl();
  const approvals = new MemoryWriteApprovals({
    clock: systemClock,
    random: webCryptoRandom,
    logger: silentLogger,
    policy: 'panel',
    approvalUrl: (id) => `https://panel.example/approvals/${id}`,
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
  const call = async (name: string, args: Args) => {
    const r = (await client.callTool({ name, arguments: args })) as {
      isError?: boolean;
      structuredContent?: unknown;
      _meta?: Record<string, unknown>;
    };
    if (r.isError !== true)
      expectOutput(
        CORE_TOOLS.find((t) => t.name === name),
        r.structuredContent,
      );
    const code = (r._meta?.[ERROR_META_KEY] as { code?: string } | undefined)?.code;
    return { isError: r.isError === true, code };
  };
  return { fake, call };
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

  it.each(CORE_TOOLS.map((t) => [t.name, t] as const))('%s: its valid calls are accepted', async (name) => {
    expect(VALID_CALLS[name], `add ${name} to harness/valid-calls.ts`).toBeDefined();
    for (const args of VALID_CALLS[name] ?? []) {
      const { fake, call } = await server();
      const r = await call(name, args);
      expect(r, JSON.stringify(args)).toEqual({ isError: false, code: undefined });
      if (name !== 'whoami') expect(fake.requests.length).toBeGreaterThan(0);
    }
  });

  it.each(CORE_TOOLS.map((t) => [t.name, t] as const))(
    '%s: a result or a typed refusal, and nothing sent when the schema refuses',
    async (_name, def) => {
      const { fake, call } = await server();
      await fc.assert(
        fc.asyncProperty(changedCall(def), async (raw) => {
          // What the server receives is what survives JSON.
          const args = JSON.parse(
            JSON.stringify(raw, (_k, v) => (typeof v === 'bigint' ? String(v) : v)) ?? '{}',
          );
          if (args === null || typeof args !== 'object' || Array.isArray(args)) return;
          const accepted = def.inputSchema.safeParse(args).success;
          const before = fake.requests.length;
          const r = await call(def.name, args);
          if (r.isError) {
            expect(r.code).toMatch(/^MB_[A-Z_]+$/);
            expect(r.code).not.toBe('MB_INTERNAL');
          }
          if (!accepted) {
            expect(r.code).toBe('MB_INPUT_INVALID');
            expect(fake.requests.length).toBe(before);
          }
          for (const sent of fake.requests.slice(before)) {
            expect(sent.path).not.toMatch(/\.\.|\/\/|[\r\n]/);
          }
        }),
        fuzz(30),
      );
      // Every request of the run left for the configured instance and nowhere else, and none was a write.
      for (const sent of fake.requests) expect(sent.url.startsWith(`${FAKE_API_BASE}/`), sent.url).toBe(true);
      expect(fake.writes).toEqual([]);
    },
    fuzzTimeout,
  );
});
