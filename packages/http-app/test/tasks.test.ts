// SPDX-License-Identifier: Apache-2.0
// MCP Tasks on the team server (ADR-0030): the whole life of a task through the SDK client, who may see it, what stops
// it, and that with tasks off nothing differs.

import { DEFAULT_LIMITS, type FetchLike } from '@mirakl-bridge/core';
import type { Storage } from '@mirakl-bridge/storage';
import { openSqliteStorage } from '@mirakl-bridge/storage-sqlite';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { TasksClientExtension } from '@modelcontextprotocol/client/ext/tasks';
import { afterEach, describe, expect, it } from 'vitest';
import { hashToken, newToken } from '../../auth/src/index.ts';
import { FakeMirakl } from '../../core/test/harness/index.ts';
import type { HostedTasks } from '../src/index.ts';
import { type Harness, harness, PUBLIC_URL, type Seeded, textOf } from './helpers.ts';

const REPORT = { name: 'report_shop_health', arguments: {} };
const EXPORT = { name: 'list_offers', arguments: { updated_from: '2026-12-20T00:00:00Z' } };

/** A fake Mirakl whose answers wait while the gate is closed; an aborted request fails as a real one does. */
function gate() {
  const fake = new FakeMirakl();
  let closed = false;
  let open: () => void = () => undefined;
  let opened = Promise.resolve();
  const state = {
    waiting: 0,
    aborted: 0,
    close() {
      closed = true;
      opened = new Promise<void>((resolve) => {
        open = resolve;
      });
    },
    open() {
      closed = false;
      open();
    },
    fetch: (async (input, init) => {
      if (closed) {
        state.waiting++;
        await new Promise<void>((resolve, reject) => {
          void opened.then(resolve);
          init?.signal?.addEventListener('abort', () => {
            state.aborted++;
            reject(new DOMException('aborted', 'AbortError'));
          });
        });
      }
      return fake.fetch(input, init);
    }) as FetchLike,
  };
  return state;
}

const open: HostedTasks[] = [];
const gates: Array<{ open(): void }> = [];
afterEach(async () => {
  for (const g of gates.splice(0)) g.open();
  for (const t of open.splice(0)) await t.close();
});

async function setup({ off, ...options }: Parameters<typeof harness>[0] & { off?: boolean } = {}) {
  const upstream = gate();
  gates.push(upstream);
  const h = await harness({
    fetch: upstream.fetch,
    ...(off === true ? {} : { tasks: { heartbeatMs: 20 } }),
    ...options,
  });
  if (h.deps.tasks !== undefined) open.push(h.deps.tasks);
  return { h, upstream };
}

async function connect(h: Harness, seeded: Seeded, headers: Record<string, string> = {}) {
  const tasks = new TasksClientExtension();
  const client = new Client(
    { name: 'test', version: '0.0.0' },
    { versionNegotiation: { mode: 'auto' }, extensions: [tasks] },
  );
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`${PUBLIC_URL}/w/${seeded.slug}/mcp`), {
      fetch: (input, init) =>
        Promise.resolve(h.app.request(input instanceof Request ? input : String(input), init)),
      requestInit: { headers: { authorization: `Bearer ${seeded.token}`, ...headers } },
    }),
  );
  return { client, tasks };
}

async function startTask(tasks: TasksClientExtension, call: typeof REPORT | typeof EXPORT = REPORT) {
  const outcome = await tasks.callTool(call);
  if (outcome.kind !== 'task') throw new Error(`expected a task, got ${textOf(outcome.result)}`);
  return outcome.task;
}

const wait = (tasks: TasksClientExtension, id: string) => tasks.waitFor(id, { pollIntervalMs: 10 });
const audit = async (h: Harness) => (await h.storage.audit.list({ limit: 100 })).items;
const actions = async (h: Harness) => (await audit(h)).map((r) => r.action);
const until = async (check: () => boolean | Promise<boolean>) => {
  for (let i = 0; i < 300; i++) {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error('condition not reached');
};

describe('tasks: the life of a task', () => {
  it('answers a report and an export with a task that completes with the result of a plain call', async () => {
    const { h } = await setup();
    const me = await h.seed();
    const { client, tasks } = await connect(h, me);
    for (const call of [REPORT, EXPORT]) {
      const task = await startTask(tasks, call);
      expect(task).toMatchObject({ status: 'working', pollIntervalMs: 5000, ttlMs: 900_000 });
      const done = await wait(tasks, task.taskId);
      expect(done.status).toBe('completed');
      expect(done.statusMessage).toBe('Finished.');
      const plain = await (await h.connect(me, 'modern')).callTool(call);
      const result = (done as { result: { structuredContent?: unknown; isError?: boolean } }).result;
      expect(result.isError).toBeUndefined();
      // The envelope ids are random: the structured rows are what must match.
      expect(result.structuredContent).toEqual(plain.structuredContent);
    }
    const log = await actions(h);
    expect(log.filter((a) => a === 'tasks.create.report_shop_health')).toHaveLength(1);
    // The task's call and the plain one.
    expect(log.filter((a) => a === 'report_shop_health')).toHaveLength(2);
    await client.close();
  });

  it('shows the requests made while it runs, and keeps the result sealed at rest', async () => {
    const storage = recording(openSqliteStorage(':memory:'));
    const { h, upstream } = await setup({ storage });
    // Close to the fake marketplace's own dates, so the export has rows.
    h.clock.advance(Date.parse('2026-12-15T00:00:00Z') - h.clock.now());
    const me = await h.seed();
    const { tasks } = await connect(h, me);
    upstream.close();
    const task = await startTask(tasks, {
      name: 'list_offers',
      arguments: { updated_from: '2026-12-01T00:00:00Z' },
    });
    await until(async () => (await tasks.get(task.taskId)).statusMessage?.startsWith('Reading') === true);
    expect((await tasks.get(task.taskId)).statusMessage).toBe(
      'Reading from Mirakl: 1 upstream request(s) so far, at most 20.',
    );
    upstream.open();
    const done = (await wait(tasks, task.taskId)) as unknown as {
      result: { structuredContent: { items: unknown[] } };
    };
    expect(done.result.structuredContent.items.length).toBeGreaterThan(0);
    const record = await storage.tasks.get(
      task.taskId,
      {
        userId: me.userId,
        tokenId: me.tokenId,
        workspaceId: me.workspace.id,
        grantId: me.grantId,
        scope: scopeOf(task.taskId),
      },
      h.clock.now(),
      { message: 'x', audit: () => ({ at: 0, kind: 'tool', action: 'x', outcome: 'ok' }) },
    );
    expect(Object.keys(record?.result ?? {}).sort()).toEqual(['ct', 'dk', 'iv', 'kv', 'v']);
    expect(JSON.stringify(record?.result)).not.toContain('offer');
  });

  it('cancels: the upstream request is aborted and the state is final', async () => {
    const { h, upstream } = await setup();
    const { tasks } = await connect(h, await h.seed());
    upstream.close();
    const task = await startTask(tasks, EXPORT);
    await until(() => upstream.waiting > 0);
    await tasks.cancel(task.taskId);
    await until(() => upstream.aborted > 0);
    upstream.open();
    await h.deps.tasks?.close();
    expect((await tasks.get(task.taskId)).status).toBe('cancelled');
    // Idempotent on a task that ended, with one audit row.
    await tasks.cancel(task.taskId);
    expect((await actions(h)).filter((a) => a === 'tasks.cancel.list_offers')).toHaveLength(1);
  });

  it('is answered and cancelled by another process on the same database', async () => {
    const storage = recording(openSqliteStorage(':memory:'));
    const { h, upstream } = await setup({ storage });
    const me = await h.seed();
    const { tasks } = await connect(h, me);
    upstream.close();
    const task = await startTask(tasks, EXPORT);
    await until(() => upstream.waiting > 0);
    // Stands for a second process: it shares the rows and holds none of the work.
    const owner = {
      userId: me.userId,
      tokenId: me.tokenId,
      workspaceId: me.workspace.id,
      grantId: me.grantId,
      scope: scopeOf(task.taskId),
    };
    expect(
      await storage.tasks.cancel(task.taskId, owner, h.clock.now(), 'Cancelled.', () => ({
        at: h.clock.now(),
        kind: 'tool',
        action: 'tasks.cancel.list_offers',
        outcome: 'ok',
      })),
    ).toBe('cancelled');
    // The process doing the work notices at its next heartbeat.
    await until(() => upstream.aborted > 0);
  });

  it('records a finished call once, also when the tool fails', async () => {
    const { h } = await setup();
    const { tasks } = await connect(h, await h.seed());
    const old = { name: 'list_offers', arguments: { updated_from: '2001-01-01T00:00:00Z' } };
    const task = await startTask(tasks, old);
    const done = await wait(tasks, task.taskId);
    expect(done).toMatchObject({ status: 'completed', result: { isError: true } });
    expect(done.statusMessage).toBe('Finished with an error: the result explains it.');
    await until(async () => (await audit(h)).some((r) => r.action === 'list_offers'));
    expect((await audit(h)).filter((r) => r.action === 'list_offers')).toMatchObject([
      { outcome: 'error', errorCode: 'MB_INPUT_INVALID' },
    ]);
  });

  it('refuses arguments that do not fit at once, without a task', async () => {
    const { h } = await setup();
    const { tasks } = await connect(h, await h.seed());
    const outcome = await tasks.callTool({ name: 'list_offers', arguments: { limit: 100_000 } });
    expect(outcome).toMatchObject({ kind: 'result', result: { isError: true } });
    expect(await actions(h)).not.toContain('tasks.create.list_offers');
  });

  it('runs only the listed tools as tasks', async () => {
    const { h } = await setup();
    const { tasks } = await connect(h, await h.seed());
    expect((await tasks.callTool({ name: 'search_orders', arguments: {} })).kind).toBe('result');
    expect((await tasks.callTool({ name: 'whoami', arguments: {} })).kind).toBe('result');
  });
});

describe('tasks: off unless asked', () => {
  it('without the setting answers plainly and has no tasks methods', async () => {
    const { h } = await setup({ off: true });
    const me = await h.seed();
    const { client, tasks } = await connect(h, me);
    expect(client.getServerCapabilities()?.extensions).toBeUndefined();
    expect((await tasks.callTool(REPORT)).kind).toBe('result');
    await expect(tasks.get('00000000-0000-4000-8000-000000000000')).rejects.toThrow(/Method not found/i);
  });

  it('answers a client that does not declare the extension as before, in both eras', async () => {
    const { h } = await setup();
    const me = await h.seed();
    for (const era of ['legacy', 'modern'] as const) {
      const client = await h.connect(me, era);
      const r = await client.callTool(REPORT);
      expect((r as { resultType?: string }).resultType).not.toBe('task');
      expect(textOf(r).length).toBeGreaterThan(0);
      await client.close();
    }
    expect(await actions(h)).not.toContain('tasks.create.report_shop_health');
  });

  it('is never offered on a pass-through workspace, whose key is not kept', async () => {
    const { h } = await setup({ config: { passThrough: true } });
    const me = await h.seed({ mode: 'pass-through' });
    const { tasks } = await connect(h, me, { 'x-mirakl-authorization': 'fake-operator-token' });
    expect((await tasks.callTool(REPORT)).kind).toBe('result');
  });
});

describe('tasks: who may see one', () => {
  const notFound = /Task not found/;

  it('answers the same for another person, another token, another workspace and an unknown id', async () => {
    const { h } = await setup();
    const me = await h.seed();
    const other = await h.seed({ slug: 'pier-street' });
    const { tasks } = await connect(h, me);
    const task = await startTask(tasks);
    await wait(tasks, task.taskId);

    // Another person on their own workspace.
    const stranger = await connect(h, other);
    // A second device of the same person.
    const second = await secondDevice(h, me);
    const same = await connect(h, second);
    for (const t of [stranger.tasks, same.tasks]) {
      await expect(t.get(task.taskId)).rejects.toThrow(notFound);
      await expect(t.cancel(task.taskId)).rejects.toThrow(notFound);
    }
    await expect(tasks.get('00000000-0000-4000-8000-000000000000')).rejects.toThrow(notFound);
    await expect(tasks.get('../etc')).rejects.toThrow(notFound);
    expect((await tasks.get(task.taskId)).status).toBe('completed');
  });

  it('hides a result when what the person may reach has changed', async () => {
    const { h } = await setup();
    const me = await h.seed();
    const { tasks } = await connect(h, me);
    const task = await startTask(tasks);
    await wait(tasks, task.taskId);
    await h.storage.grants.update(me.grantId, { shopIds: [2001] });
    await expect(tasks.get(task.taskId)).rejects.toThrow(notFound);
  });

  it.each(['token', 'grant', 'user'] as const)(
    'stops the work and denies the result once the %s is gone',
    async (what) => {
      const { h, upstream } = await setup();
      const me = await h.seed();
      const { tasks } = await connect(h, me);
      upstream.close();
      const task = await startTask(tasks, EXPORT);
      await until(() => upstream.waiting > 0);
      const now = h.clock.now();
      if (what === 'token') await h.storage.tokens.revoke(me.tokenId, now);
      if (what === 'grant') await h.storage.grants.delete(me.grantId, now);
      if (what === 'user') await h.storage.users.update(me.userId, { disabledAt: now });
      await until(() => upstream.aborted > 0);
      await expect(tasks.get(task.taskId)).rejects.toThrow();
      await h.deps.tasks?.close();
      await until(async () => (await actions(h)).includes('list_offers'));
    },
  );
});

describe('tasks: limits and endings', () => {
  it('caps the running tasks of one person', async () => {
    const { h, upstream } = await setup({ tasks: { heartbeatMs: 20, limits: { runningPerPerson: 1 } } });
    const { tasks } = await connect(h, await h.seed());
    upstream.close();
    await startTask(tasks, EXPORT);
    const refused = await tasks.callTool(REPORT);
    expect(refused).toMatchObject({ kind: 'result', result: { isError: true } });
    expect(textOf((refused as { result: unknown }).result)).toContain('MB_RATE_LIMITED');
  });

  it('caps the tasks of one process', async () => {
    const { h, upstream } = await setup({ tasks: { heartbeatMs: 20, limits: { runningPerProcess: 1 } } });
    const first = await connect(h, await h.seed());
    const second = await connect(h, await h.seed({ slug: 'pier-street' }));
    upstream.close();
    await startTask(first.tasks, EXPORT);
    expect((await second.tasks.callTool(REPORT)).kind).toBe('result');
  });

  it('fails a task that runs too long', async () => {
    const { h, upstream } = await setup({ tasks: { heartbeatMs: 20, limits: { timeLimitMs: 100 } } });
    const { tasks } = await connect(h, await h.seed());
    upstream.close();
    const task = await startTask(tasks, EXPORT);
    const done = await wait(tasks, task.taskId);
    expect(done).toMatchObject({
      status: 'failed',
      statusMessage: 'The task ran longer than this server allows.',
    });
    expect(upstream.aborted).toBeGreaterThan(0);
  });

  it('records a running task as failed on shutdown', async () => {
    const { h, upstream } = await setup();
    const { tasks } = await connect(h, await h.seed());
    upstream.close();
    const task = await startTask(tasks, EXPORT);
    await until(() => upstream.waiting > 0);
    await h.deps.tasks?.close();
    expect(await tasks.get(task.taskId)).toMatchObject({
      status: 'failed',
      statusMessage: 'The server stopped before the task finished.',
    });
  });

  it('reports the task of a process that died as failed, once its lease lapsed', async () => {
    const { h, upstream } = await setup({ tasks: { heartbeatMs: 1_000_000, leaseMs: 15_000 } });
    const { tasks } = await connect(h, await h.seed());
    upstream.close();
    const task = await startTask(tasks, REPORT);
    expect((await tasks.get(task.taskId)).status).toBe('working');
    // No heartbeat for longer than the lease: what a dead process looks like.
    h.clock.advance(20_000);
    expect(await tasks.get(task.taskId)).toMatchObject({
      status: 'failed',
      error: { message: 'The server stopped working on this task before it finished.' },
    });
    expect(await actions(h)).toContain('tasks.lost.report_shop_health');
  });

  it('forgets a task when its time to live is over', async () => {
    const { h } = await setup();
    const { tasks } = await connect(h, await h.seed());
    const task = await startTask(tasks);
    await wait(tasks, task.taskId);
    h.clock.advance(900_000);
    await expect(tasks.get(task.taskId)).rejects.toThrow(/Task not found/);
    await h.deps.tasks?.purge();
  });

  it('charges a quota once per task, with what the work really made', async () => {
    const { h, upstream } = await setup();
    const me = await h.seed();
    await h.storage.grants.update(me.grantId, { quotas: { callsPerDay: 5, upstreamPerDay: 100 } });
    const usage = async () => (await h.storage.quotas.usage([me.grantId], h.clock.now())).get(me.grantId);
    const { tasks } = await connect(h, me);
    upstream.close();
    const task = await startTask(tasks, EXPORT);
    // Reserved while it runs: the response of the call did not give it back.
    expect(await usage()).toMatchObject({ callsDay: 1, upstreamDay: 3 });
    upstream.open();
    await wait(tasks, task.taskId);
    await until(async () => (await usage())?.upstreamDay === 1);
    for (let i = 0; i < 3; i++) await tasks.get(task.taskId);
    expect(await usage()).toMatchObject({ callsDay: 1, upstreamDay: 1 });
  });

  it('counts polls in the request limits of the device', async () => {
    const { h } = await setup({
      config: {
        rateLimits: {
          perUserPerMinute: 1000,
          perDevicePerMinute: 6,
          perAdminPerMinute: 100,
          authFailuresPerMinute: 5,
        },
      },
    });
    const { tasks } = await connect(h, await h.seed());
    const task = await startTask(tasks);
    await expect(
      (async () => {
        for (let i = 0; i < 10; i++) await tasks.get(task.taskId);
      })(),
    ).rejects.toThrow();
  });

  it('keeps the call budget of the plain call', async () => {
    const { h } = await setup({ limits: { ...DEFAULT_LIMITS, callBudget: 4 } });
    const { tasks } = await connect(h, await h.seed());
    const task = await startTask(tasks, EXPORT);
    expect((await wait(tasks, task.taskId)).status).toBe('completed');
  });
});

/** The scope hash each task was created with: tests use it to act as the owner against storage. */
const scopes = new Map<string, string>();
function recording(storage: Storage): Storage {
  const tasks: Storage['tasks'] = {
    ...storage.tasks,
    create: (input, ...rest) => {
      scopes.set(input.id, input.scope);
      return storage.tasks.create(input, ...rest);
    },
  };
  return { ...storage, tasks };
}
const scopeOf = (id: string): string => scopes.get(id) as string;

async function secondDevice(h: Harness, me: Seeded): Promise<Seeded> {
  const token = newToken('device');
  const record = await h.storage.tokens.create(
    {
      kind: 'device',
      userId: me.userId,
      workspaceId: me.workspace.id,
      name: 'desktop',
      hash: await hashToken(token),
      expiresAt: h.clock.now() + 86_400_000,
    },
    h.clock.now(),
  );
  return { ...me, token, tokenId: record.id };
}
