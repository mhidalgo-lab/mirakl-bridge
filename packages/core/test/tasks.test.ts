// SPDX-License-Identifier: Apache-2.0
// The in-process task hosting (stdio, ADR-0030): caps, time limit, shutdown and the list of task-capable tools.
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { TasksClientExtension } from '@modelcontextprotocol/client/ext/tasks';
import { createMcpHandler } from '@modelcontextprotocol/server';
import { describe, expect, it } from 'vitest';
import {
  buildMcpServer,
  createMemoryTaskHosting,
  type FetchLike,
  isTaskCapable,
  READ_TOOLS,
  silentLogger,
  TASK_TOOLS,
  type TaskLimits,
  WRITE_TOOLS,
} from '../src/index.ts';
import { FakeMirakl, testContext } from './harness/index.ts';

const REPORT = { name: 'report_shop_health', arguments: {} };

async function connect(limits: Partial<TaskLimits> = {}) {
  const fake = new FakeMirakl();
  const state = { held: false, aborted: 0 };
  const fetch: FetchLike = async (input, init) => {
    if (state.held)
      await new Promise((_, reject) =>
        init?.signal?.addEventListener('abort', () => {
          state.aborted++;
          reject(new DOMException('aborted', 'AbortError'));
        }),
      );
    return fake.fetch(input, init);
  };
  const hosting = createMemoryTaskHosting({ logger: silentLogger, limits });
  const handler = createMcpHandler(() =>
    buildMcpServer({ tools: READ_TOOLS, tasks: hosting, contextFor: () => testContext({ fetch }) }),
  );
  const tasks = new TasksClientExtension();
  const client = new Client(
    { name: 'test', version: '0.0.0' },
    { versionNegotiation: { mode: 'auto' }, extensions: [tasks] },
  );
  await client.connect(
    new StreamableHTTPClientTransport(new URL('http://localhost/mcp'), {
      fetch: (input, init) =>
        handler.fetch(input instanceof Request ? input : new Request(String(input), init)),
    }),
  );
  const start = async () => {
    const o = await tasks.callTool(REPORT);
    if (o.kind !== 'task') throw new Error('expected a task');
    return o.task.taskId;
  };
  return { state, hosting, tasks, start };
}

describe('task-capable tools', () => {
  it('are a fixed list of read tools, never a write tool', () => {
    expect(
      READ_TOOLS.filter(isTaskCapable)
        .map((t) => t.name)
        .sort(),
    ).toEqual([...TASK_TOOLS].sort());
    expect(WRITE_TOOLS.filter(isTaskCapable)).toEqual([]);
  });
});

describe('in-process tasks', () => {
  it('cap the running and the retained tasks', async () => {
    const running = await connect({ runningPerPerson: 1 });
    running.state.held = true;
    await running.start();
    expect((await running.tasks.callTool(REPORT)).kind).toBe('result');
    await running.hosting.close();

    const stored = await connect({ storedPerPerson: 1 });
    await stored.tasks.waitFor(await stored.start(), { pollIntervalMs: 5 });
    expect((await stored.tasks.callTool(REPORT)).kind).toBe('result');
    await stored.hosting.close();
  });

  it('fail a task that runs too long, aborting its requests', async () => {
    const t = await connect({ timeLimitMs: 50 });
    t.state.held = true;
    const done = await t.tasks.waitFor(await t.start(), { pollIntervalMs: 5 });
    expect(done).toMatchObject({
      status: 'failed',
      statusMessage: 'The task ran longer than this server allows.',
    });
    expect(t.state.aborted).toBeGreaterThan(0);
    await t.hosting.close();
  });

  it('expire, and stop all work on close', async () => {
    const t = await connect({ ttlMs: 30 });
    const id = await t.start();
    await new Promise((r) => setTimeout(r, 80));
    await expect(t.tasks.get(id)).rejects.toThrow(/Task not found/);

    const u = await connect();
    u.state.held = true;
    const running = await u.start();
    await u.hosting.close();
    expect(u.state.aborted).toBeGreaterThan(0);
    await expect(u.tasks.get(running)).rejects.toThrow(/Task not found/);
    // Nothing starts after close.
    expect((await u.tasks.callTool(REPORT)).kind).toBe('result');
  });
});
