// SPDX-License-Identifier: Apache-2.0
// Test setup for write tools (ADR-0024): a server with every tool, a fake Mirakl, an in-memory approvals store, and a
// client that answers elicitations. `era` picks the protocol: modern (2026-07-28, stateless HTTP), a 2025-era session
// (stdio, served by the SDK shim), or a 2025-era client on stateless HTTP (panel only).
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { createMcpHandler, InMemoryTransport } from '@modelcontextprotocol/server';
import {
  buildMcpServer,
  CORE_TOOLS,
  type Connection,
  createLogger,
  MemoryWriteApprovals,
  type TelemetryObserver,
  type ToolContext,
  webCryptoRandom,
} from '../src/index.ts';
import {
  FakeMirakl,
  type FakeOptions,
  operatorConnection,
  sellerConnection,
  testContext,
} from './harness/index.ts';
import { expectOutput } from './harness/output-schema.ts';

export type ElicitAnswer = { action: 'accept' | 'decline' | 'cancel'; content?: Record<string, unknown> };

export interface Setup {
  readonly fake: FakeMirakl;
  readonly approvals: MemoryWriteApprovals;
  readonly logs: Array<{ msg: string; fields: Record<string, unknown> }>;
  readonly elicitations: Array<Record<string, unknown>>;
  readonly clock: { now: number };
  call(
    args: Record<string, unknown>,
    tool?: string,
  ): Promise<{ isError: boolean; text: string; structured?: Record<string, unknown> }>;
}

export async function setup(
  options: {
    fake?: FakeOptions;
    answer?: ElicitAnswer | ((params: Record<string, unknown>) => ElicitAnswer);
    elicitation?: { form?: object; url?: object } | false;
    policy?: 'client' | 'panel';
    panel?: boolean;
    dailyLimit?: number;
    carrierDomains?: readonly string[];
    writes?: boolean;
    connections?: readonly Connection[];
    approvals?: MemoryWriteApprovals;
    telemetry?: TelemetryObserver;
    /**
     * `modern` (default): protocol 2026-07-28, approvals ride on input_required results. `legacy-session`: a 2025-era
     * client on a session (stdio), served by the SDK's shim. `legacy-stateless`: a 2025-era client on stateless HTTP.
     */
    era?: 'modern' | 'legacy-session' | 'legacy-stateless';
  } = {},
): Promise<Setup> {
  const era = options.era ?? 'modern';
  const fake = new FakeMirakl(options.fake);
  const logs: Setup['logs'] = [];
  const clock = { now: Date.parse('2026-12-01T10:00:00Z') };
  const logger = createLogger({
    level: 'info',
    sink: (line) => {
      const { msg, ...fields } = JSON.parse(line) as { msg: string } & Record<string, unknown>;
      logs.push({ msg, fields });
    },
  });
  const approvals =
    options.approvals ??
    new MemoryWriteApprovals({
      clock: { now: () => clock.now },
      random: webCryptoRandom,
      logger,
      ...(options.dailyLimit === undefined ? {} : { dailyLimit: options.dailyLimit }),
      ...(options.policy === undefined ? {} : { policy: options.policy }),
      ...(options.carrierDomains === undefined ? {} : { carrierDomains: options.carrierDomains }),
      ...(options.panel === true
        ? { approvalUrl: (id: string) => `https://mb.example.test/account/approvals/${id}` }
        : {}),
    });
  const build = () =>
    buildMcpServer({
      tools: CORE_TOOLS,
      contextFor: (): ToolContext => ({
        ...testContext({
          fetch: fake.fetch,
          connections: options.connections ?? [
            { ...operatorConnection(), writes: true },
            { ...sellerConnection(), writes: true },
          ],
        }),
        clock: { now: () => clock.now },
        ...(options.writes === false ? {} : { writes: approvals }),
      }),
      sessionful: era === 'legacy-session',
      ...(options.telemetry === undefined ? {} : { telemetry: options.telemetry }),
    });
  const elicitations: Array<Record<string, unknown>> = [];
  const capabilities = (
    options.elicitation === false ? {} : { elicitation: options.elicitation ?? { form: {} } }
  ) as ConstructorParameters<typeof Client>[1] extends infer O
    ? O extends { capabilities?: infer C }
      ? C
      : never
    : never;
  const client = new Client(
    { name: 'test', version: '0.0.0' },
    { capabilities, ...(era === 'modern' ? { versionNegotiation: { mode: 'auto' as const } } : {}) },
  );
  if (options.elicitation !== false) {
    client.setRequestHandler('elicitation/create', async (request) => {
      const params = request.params as unknown as Record<string, unknown>;
      elicitations.push(params);
      const a = options.answer ?? { action: 'accept', content: { approve: true } };
      return (typeof a === 'function' ? a(params) : a) as never;
    });
  }
  if (era === 'legacy-session') {
    // stdio-like: one server for the whole session.
    const [c, t] = InMemoryTransport.createLinkedPair();
    await build().connect(t);
    await client.connect(c);
  } else {
    // HTTP-like: stateless, a fresh server per request (ADR-0005).
    const handler = createMcpHandler(build);
    const transport = new StreamableHTTPClientTransport(new URL('http://127.0.0.1/mcp'), {
      fetch: (input, init) =>
        handler.fetch(new Request(input instanceof Request ? input : String(input), init)),
    });
    await client.connect(transport);
  }
  return {
    fake,
    approvals,
    logs,
    elicitations,
    clock,
    async call(args, tool = 'confirm_order_shipment') {
      const r = (await client.callTool({ name: tool, arguments: args })) as {
        isError?: boolean;
        content: Array<{ text?: string }>;
        structuredContent?: Record<string, unknown>;
      };
      if (r.isError !== true)
        expectOutput(
          CORE_TOOLS.find((t) => t.name === tool),
          r.structuredContent,
        );
      return {
        isError: r.isError === true,
        text: r.content.map((x) => x.text ?? '').join('\n'),
        ...(r.structuredContent === undefined ? {} : { structured: r.structuredContent }),
      };
    },
  };
}

/** Requests that changed something (PUT, POST). */
export const puts = (fake: FakeMirakl): FakeMirakl['requests'] =>
  fake.requests.filter((r) => r.method !== 'GET');
/** The write audit events logged by the in-memory approvals, in order. */
export const events = (s: Setup): string[] => s.logs.map((l) => l.msg).filter((m) => m.startsWith('write.'));
