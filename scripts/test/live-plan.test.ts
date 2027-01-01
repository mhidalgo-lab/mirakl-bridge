// SPDX-License-Identifier: Apache-2.0
// The live suite's plan (live/plan.ts), run on the fake marketplace: it covers every read tool, and it tells a skip
// and a failure from a pass.
import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { describe, expect, it } from 'vitest';
import { liveTarget } from '../../live/env.ts';
import { type Answer, evidence, type Facts, LIVE_PLAN, type Outcome, runStep } from '../../live/plan.ts';
import { buildMcpServer, type Connection, READ_TOOLS } from '../../packages/core/src/index.ts';
import {
  FakeMirakl,
  operatorConnection,
  sellerConnection,
  testContext,
} from '../../packages/core/test/harness/index.ts';

const NOW = Date.parse('2026-12-08T12:00:00Z');

async function runPlan(connection: Connection, fake = new FakeMirakl()): Promise<Outcome[]> {
  const server = buildMcpServer({
    tools: READ_TOOLS.filter((t) => t.roles.includes(connection.role)),
    contextFor: () => testContext({ fetch: fake.fetch, connections: [connection], now: NOW }),
  });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(b);
  const client = new Client({ name: 'plan', version: '0.0.0' });
  await client.connect(a);
  const offered = new Set((await client.listTools()).tools.map((t) => t.name));
  const call = async (name: string, args: Record<string, unknown>): Promise<Answer> => {
    const r = await client.callTool({ name, arguments: args });
    const error = r._meta?.['mirakl-bridge/error'] as { code?: string } | undefined;
    return {
      isError: r.isError === true,
      code: error?.code,
      structured: r.structuredContent as Record<string, unknown> | undefined,
    };
  };
  const facts: Facts = {};
  const outcomes: Outcome[] = [];
  for (const step of LIVE_PLAN) outcomes.push(await runStep(step, facts, offered, call, NOW));
  return outcomes;
}
const by = (outcomes: Outcome[], status: Outcome['status']) => outcomes.filter((o) => o.status === status);

describe('the live plan', () => {
  it('has a step for every read tool and for nothing else', () => {
    expect([...new Set(LIVE_PLAN.map((s) => s.tool))].sort()).toEqual(READ_TOOLS.map((t) => t.name).sort());
  });

  it.each([
    ['operator', operatorConnection(), []],
    ['seller', sellerConnection(), ['list_shops', 'report_shop_health']],
  ] as const)('passes on the fake marketplace as %s', async (_, connection, skipped) => {
    const outcomes = await runPlan({ ...connection, accounting: true });
    expect(by(outcomes, 'failed')).toEqual([]);
    expect(by(outcomes, 'skipped').map((o) => o.step)).toEqual(skipped);
  });

  it('skips with a reason what the instance does not have, and fails on an error', async () => {
    const outcomes = await runPlan(operatorConnection(), new FakeMirakl({ missing: ['/returns'] }));
    const of = (step: string) => outcomes.find((o) => o.step === step);
    expect(of('list_returns')).toMatchObject({ status: 'skipped' });
    expect(of('list_accounting_documents')).toMatchObject({ status: 'skipped' });
    const down = await runPlan(operatorConnection(), new FakeMirakl({ status: 500 }));
    expect(down.find((o) => o.step === 'search_orders')).toMatchObject({ status: 'failed' });
    expect(down.find((o) => o.step === 'diagnose_order')).toMatchObject({
      status: 'skipped',
      detail: 'the instance showed no order',
    });
  });

  it('writes evidence without anything the instance returned', async () => {
    const text = evidence(
      { revision: 'abc1234', version: '0.0.0', date: '2026-12-08', path: 'test', role: 'operator' },
      await runPlan(operatorConnection()),
    );
    expect(text).toContain('| search_orders | passed |');
    expect(text).not.toMatch(/ORD-|PRD-|Pine|Lumen|example|2001/);
  });

  it('takes a deployed server only over https, with a token', () => {
    const server = 'https://bridge.example/w/main/mcp';
    expect(liveTarget({ MB_LIVE_SERVER: server, MB_LIVE_DEVICE_TOKEN: 't' })).toMatchObject({
      kind: 'server',
    });
    expect(() => liveTarget({ MB_LIVE_SERVER: server })).toThrow('go together');
    expect(() =>
      liveTarget({ MB_LIVE_SERVER: 'http://bridge.example/mcp', MB_LIVE_DEVICE_TOKEN: 't' }),
    ).toThrow('https');
    expect(liveTarget({})).toBeUndefined();
  });
});
