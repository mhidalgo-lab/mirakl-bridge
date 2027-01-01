// SPDX-License-Identifier: Apache-2.0
// Read-only checks against a real Mirakl test instance: every read tool (live/plan.ts). Assertions are about shape,
// never about a marketplace's data, and nothing the instance returns is printed or written. Skipped without MB_LIVE_URL
// and a MB_LIVE_* credential, or MB_LIVE_SERVER and MB_LIVE_DEVICE_TOKEN for a deployed team server.
import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pkg from '../apps/cli/package.json' with { type: 'json' };
import { buildMcpServer, READ_TOOLS } from '../packages/core/src/index.ts';
import { testContext } from '../packages/core/test/harness/index.ts';
import { type LiveTarget, liveReport, liveTarget } from './env.ts';
import {
  type Answer,
  type Args,
  evidence,
  type Facts,
  LIVE_PLAN,
  type Outcome,
  runStep,
  stepName,
} from './plan.ts';
import { readonlyFetch } from './readonly-fetch.ts';

const target = liveTarget();

async function connect(to: LiveTarget): Promise<Client> {
  const client = new Client({ name: 'live', version: '0.0.0' });
  if (to.kind === 'server') {
    await client.connect(
      new StreamableHTTPClientTransport(to.url, {
        requestInit: { headers: { authorization: `Bearer ${to.token.reveal()}` }, redirect: 'error' },
      }),
    );
    return client;
  }
  const { connection } = to;
  const fetch = readonlyFetch(
    connection.apiBase,
    connection.auth.kind === 'oauth2' ? connection.auth.tokenUrl : undefined,
  );
  const server = buildMcpServer({
    tools: READ_TOOLS.filter(
      (t) =>
        t.roles.includes(connection.role) && (t.group !== 'accounting' || connection.accounting === true),
    ),
    contextFor: () => testContext({ fetch, connections: [connection] }),
  });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(b);
  await client.connect(a);
  return client;
}

describe.skipIf(target === undefined)('live marketplace', () => {
  let client: Client;
  let offered: ReadonlySet<string> = new Set();
  const facts: Facts = target?.orderId === undefined ? {} : { orderId: target.orderId };
  const outcomes: Outcome[] = [];

  const call = async (name: string, args: Args): Promise<Answer> => {
    const r = (await client.callTool({ name, arguments: args })) as {
      isError?: boolean;
      structuredContent?: Record<string, unknown>;
      _meta?: Record<string, { code?: string } | undefined>;
    };
    return {
      isError: r.isError === true,
      code: r._meta?.['mirakl-bridge/error']?.code,
      structured: r.structuredContent,
    };
  };

  beforeAll(async () => {
    if (target === undefined) return;
    client = await connect(target);
    offered = new Set((await client.listTools()).tools.map((t) => t.name));
  });

  afterAll(async () => {
    await client?.close();
    const file = liveReport();
    if (file === undefined || outcomes.length === 0) return;
    const revision = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim();
    const info = {
      revision,
      // A deployed server tells its own version; the harness of a local run has none.
      version: target?.kind === 'server' ? (facts.version ?? 'unknown') : pkg.version,
      date: new Date().toISOString().slice(0, 10),
      path: target?.kind === 'server' ? 'a deployed team server over HTTP' : 'this checkout, in memory',
      role: facts.role ?? 'unknown',
    };
    appendFileSync(file, `${evidence(info, outcomes)}\n`);
  });

  for (const step of LIVE_PLAN)
    it(stepName(step), async (ctx) => {
      const outcome = await runStep(step, facts, offered, call, Date.now());
      outcomes.push(outcome);
      if (outcome.status === 'skipped') ctx.skip(outcome.detail);
      expect(outcome.status, outcome.detail).toBe('passed');
    });

  it('read at least the connection and the orders', () => {
    const passed = outcomes.filter((o) => o.status === 'passed').map((o) => o.step);
    expect(passed).toEqual(expect.arrayContaining(['whoami', 'search_orders']));
  });
});
