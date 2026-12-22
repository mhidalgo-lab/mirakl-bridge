// SPDX-License-Identifier: Apache-2.0
// MCP Tasks over stdio (ADR-0030): the CLI as a child process with MB_TASKS, driven by the SDK client with the tasks
// extension, against the fake upstream; and that without the setting nothing differs.
import { fileURLToPath } from 'node:url';
import { createLogger, type FetchLike } from '@mirakl-bridge/core';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { TasksClientExtension } from '@modelcontextprotocol/client/ext/tasks';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FAKE_OPERATOR_KEY, FakeMirakl } from '../../../packages/core/test/harness/index.ts';
import { startServe } from '../src/serve/index.ts';
import { cli, freePort, scratch, seed } from './cli-helpers.ts';
import { type FakeHttpServer, serveFake } from './fake-server.ts';

const ENTRY = fileURLToPath(new URL('../src/index.ts', import.meta.url));
const REPORT = { name: 'report_shop_health', arguments: {} };

/** The fake, with answers held while `hold` is pending. */
const fake = new FakeMirakl();
let hold: Promise<void> | undefined;
let waiting = 0;
const held = {
  fetch: (async (input, init) => {
    if (hold !== undefined) {
      waiting++;
      await hold;
    }
    return fake.fetch(input, init);
  }) as FetchLike,
} as FakeMirakl;
let server: FakeHttpServer;
beforeAll(async () => {
  server = await serveFake(held);
});
afterAll(() => server.close());

async function connect(extra: Record<string, string>) {
  let stderr = '';
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ['--conditions=source', ENTRY],
    env: {
      PATH: process.env['PATH'] ?? '',
      MB_URL: 'https://harbor-lane.mirakl.net',
      MB_TOKEN: FAKE_OPERATOR_KEY,
      MB_TEST_ENDPOINT: server.endpoint,
      ...extra,
    },
    stderr: 'pipe',
  });
  transport.stderr?.on('data', (d: Buffer) => {
    stderr += d.toString();
  });
  const tasks = new TasksClientExtension();
  const client = new Client(
    { name: 'e2e', version: '0.0.0' },
    { versionNegotiation: { mode: 'auto' }, extensions: [tasks] },
  );
  await client.connect(transport);
  return { client, tasks, stderr: () => stderr };
}

describe('stdio tasks', () => {
  it('runs a report as a task, and cancels one', async () => {
    const { client, tasks, stderr } = await connect({ MB_TASKS: 'true' });
    const outcome = await tasks.callTool(REPORT);
    if (outcome.kind !== 'task') throw new Error('expected a task');
    const done = await tasks.waitFor(outcome.task.taskId, { pollIntervalMs: 20 });
    expect(done).toMatchObject({ status: 'completed', statusMessage: expect.any(String) });
    expect((done as unknown as { result: { content: unknown[] } }).result.content.length).toBeGreaterThan(0);

    let release: () => void = () => undefined;
    hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    const second = await tasks.callTool(REPORT);
    if (second.kind !== 'task') throw new Error('expected a task');
    expect((await tasks.get(second.task.taskId)).status).toBe('working');
    await tasks.cancel(second.task.taskId);
    expect((await tasks.get(second.task.taskId)).status).toBe('cancelled');
    release();
    hold = undefined;
    await client.close();
    expect(waiting).toBeGreaterThan(0);
    expect(stderr()).toContain('MB_TASKS is on');
    expect(stderr()).not.toContain(FAKE_OPERATOR_KEY);
  });

  it('without MB_TASKS answers plainly', async () => {
    const { client, tasks } = await connect({});
    expect((await tasks.callTool(REPORT)).kind).toBe('result');
    expect(client.getServerCapabilities()?.extensions).toBeUndefined();
    await client.close();
  });
});

describe('serve with MB_TASKS', () => {
  it('serves a task and shuts down with one still running', async () => {
    const s = scratch(server.endpoint, { MB_TASKS: 'true' });
    const lines: string[] = [];
    const logger = createLogger({ level: 'debug', sink: (l) => void lines.push(l) });
    try {
      await seed(s.env);
      await cli(
        ['admin', 'grant', 'add', '--workspace', 'harbor', '--user', 'ada@harbor-lane.example'],
        s.env,
      );
      const issued = await cli(
        [
          'admin',
          'token',
          'create',
          '--workspace',
          'harbor',
          '--user',
          'ada@harbor-lane.example',
          '--name',
          'laptop',
          '--token-only',
        ],
        s.env,
      );
      const token = issued.out.trim();
      const port = await freePort();
      const handle = await startServe(
        { ...s.env, MB_PUBLIC_URL: `http://127.0.0.1:${port}`, MB_LISTEN: `127.0.0.1:${port}` },
        { logger },
      );
      const tasks = new TasksClientExtension();
      const client = new Client(
        { name: 'e2e', version: '0.0.0' },
        { versionNegotiation: { mode: 'auto' }, extensions: [tasks] },
      );
      await client.connect(
        new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/w/harbor/mcp`), {
          requestInit: { headers: { authorization: `Bearer ${token}` } },
        }),
      );
      const first = await tasks.callTool(REPORT);
      if (first.kind !== 'task') throw new Error('expected a task');
      expect((await tasks.waitFor(first.task.taskId, { pollIntervalMs: 20 })).status).toBe('completed');
      let release: () => void = () => undefined;
      hold = new Promise<void>((resolve) => {
        release = resolve;
      });
      expect((await tasks.callTool(REPORT)).kind).toBe('task');
      await client.close();
      // The upstream never answers: close aborts the work and returns.
      await handle.close();
      release();
      hold = undefined;
      expect(lines.join('\n')).not.toContain(token);
    } finally {
      s.cleanup();
    }
  });
});
