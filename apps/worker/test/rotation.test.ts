// SPDX-License-Identifier: Apache-2.0
// Scheduled key rotation on D1 (P3-08): batches within the per-invocation budget, resumable, unreadable credentials
// reported (status, admin endpoint, log by id and label), and nothing printed that is a key or a secret.
import { env } from 'cloudflare:workers';
import {
  credentialAad,
  generateMasterKey,
  loadKeyring,
  ROTATION_STATUS_KEY,
  seal,
  unseal,
} from '@mirakl-bridge/auth';
import { createLogger } from '@mirakl-bridge/core';
import { bootstrapOwner } from '@mirakl-bridge/http-app';
import { newId, type Storage } from '@mirakl-bridge/storage';
import { meteredD1, openD1Storage } from '@mirakl-bridge/storage-d1';
import { beforeEach, describe, expect, it } from 'vitest';
import { bootRuntime, type WorkerRuntime } from '../src/boot.ts';
import { PURGE_HOUR_UTC, purgesOn, SCHEDULE_CRON } from '../src/crons.ts';
import type { WorkerEnv } from '../src/env.ts';
import { parseStatus, RETRY_AFTER_ATTENTION_MS, ROTATE_PER_RUN, rotateOnce } from '../src/rotation.ts';
import { runScheduled } from '../src/scheduled.ts';
import { emptyD1 } from './d1-shim.ts';

const K1 = generateMasterKey(1);
const K2 = generateMasterKey(2);
const K7 = generateMasterKey(7);
const NOW = Date.UTC(2026, 11, 15, 3, 17);
const PLAIN = 'harbor-lane-secret-0000';

let storage: Storage;
let logs: string[];
let meter: ReturnType<typeof meteredD1>;

async function seedCredentials(count: number, key: string, prefix = 'ops'): Promise<string[]> {
  const keyring = await loadKeyring({ current: key });
  const instance =
    (await storage.instances.byName('harbor')) ??
    (await storage.instances.create({ name: 'harbor', apiBase: 'https://harbor-lane.mirakl.net/api' }, NOW));
  const ids: string[] = [];
  for (let i = 0; i < count; i++) {
    const id = newId('crd');
    await storage.credentials.create(
      {
        id,
        instanceId: instance.id,
        name: `${prefix}${i}`,
        role: 'operator',
        authKind: 'bearer',
        sealed: await seal(
          keyring,
          `${PLAIN}${i}`,
          credentialAad({ id, instanceId: instance.id, role: 'operator' }),
        ),
        hint: '0000',
      },
      NOW + i,
    );
    ids.push(id);
  }
  return ids;
}

async function boot(previous: string | undefined, current = K2): Promise<WorkerRuntime> {
  const db = (env as unknown as { DB: NonNullable<WorkerEnv['DB']> }).DB;
  return bootRuntime(
    {
      DB: db,
      MB_PUBLIC_URL: 'https://mcp.example.test',
      MB_MASTER_KEY: current,
      ...(previous === undefined ? {} : { MB_MASTER_KEY_PREVIOUS: previous }),
    },
    {
      onUsage: meter.onUsage,
      logger: createLogger({ level: 'debug', sink: (line) => void logs.push(line) }),
      clock: { now: () => NOW },
    },
  );
}

beforeEach(async () => {
  const db = await emptyD1();
  storage = openD1Storage(db);
  await storage.migrate();
  logs = [];
  meter = meteredD1();
});

const cron = (c: string, scheduledTime = NOW) => ({ cron: c, scheduledTime });
/** A time whose UTC hour is not the purge hour, and one in the first ten minutes of it. */
const atUtc = (hour: number, minute: number) => {
  const d = new Date(NOW);
  d.setUTCHours(hour, minute, 0, 0);
  return d.getTime();
};
const NOT_PURGE = atUtc((PURGE_HOUR_UTC + 5) % 24, 30);
const PURGE_SLOT = atUtc(PURGE_HOUR_UTC, 0);

describe('scheduled key rotation', () => {
  it('re-wraps in bounded batches across runs and every secret still opens under the new key alone', async () => {
    const ids = await seedCredentials(3 * ROTATE_PER_RUN + 1, K1);
    const runtime = await boot(K1);
    const runs: number[] = [];
    for (let i = 0; i < 8; i++) {
      meter.take();
      const report = await rotateOnce(runtime, NOW + i * 600_000);
      runs.push(meter.take().calls);
      if (!report.ran) break;
      if (report.status.state === 'complete') break;
      expect(report.status.state).toBe('running');
      expect(report.status.rewrapped).toBe((i + 1) * ROTATE_PER_RUN);
    }
    const status = parseStatus(await storage.settings.get(ROTATION_STATUS_KEY));
    expect(status).toMatchObject({
      state: 'complete',
      rewrapped: 3 * ROTATE_PER_RUN + 1,
      failedCount: 0,
      currentVersion: 2,
    });
    // two queries per credential, one status read, one list, one status write: well inside 50 D1 queries per invocation
    expect(Math.max(...runs)).toBeLessThanOrEqual(2 * ROTATE_PER_RUN + 3);
    const only2 = await loadKeyring({ current: K2 });
    for (const [i, id] of ids.entries()) {
      const c = await storage.credentials.get(id);
      expect(c?.sealed.kv).toBe(2);
      expect((await unseal(only2, c?.sealed as never, credentialAad(c as never))).reveal()).toBe(
        `${PLAIN}${i}`,
      );
    }
    // finished: later runs cost no D1 query beyond reading the status
    meter.take();
    expect(await rotateOnce(runtime, NOW + 9_000_000)).toEqual({ ran: false, reason: 'complete' });
    expect(meter.take().calls).toBe(1);
    expect((await storage.audit.list()).items.filter((a) => a.action === 'key.rotate')).toHaveLength(1);
  });

  it('resumes after an interruption: a new isolate continues from the stored cursor', async () => {
    await seedCredentials(ROTATE_PER_RUN + 4, K1);
    const first = await boot(K1);
    const a = await rotateOnce(first, NOW);
    expect(a).toMatchObject({ ran: true, status: { state: 'running', rewrapped: ROTATE_PER_RUN } });
    const second = await boot(K1); // a fresh isolate
    const b = await rotateOnce(second, NOW + 600_000);
    expect(b).toMatchObject({ ran: true, status: { state: 'complete', rewrapped: ROTATE_PER_RUN + 4 } });
  });

  it('does nothing without MB_MASTER_KEY_PREVIOUS, and touches no D1 row', async () => {
    await seedCredentials(2, K2);
    const runtime = await boot(undefined);
    meter.take();
    expect(await rotateOnce(runtime, NOW)).toEqual({ ran: false, reason: 'no-previous-key' });
    expect(meter.take().calls).toBe(0);
    expect(await storage.settings.get(ROTATION_STATUS_KEY)).toBeUndefined();
  });

  it('reports credentials that cannot be re-wrapped, by id and label, and keeps going with the rest', async () => {
    const good = await seedCredentials(3, K1, 'good');
    const bad = await seedCredentials(2, K7, 'lost'); // wrapped under a key version this Worker does not have
    const runtime = await boot(K1);
    const report = await rotateOnce(runtime, NOW);
    expect(report.ran && report.status.state).toBe('attention');
    const status = parseStatus(await storage.settings.get(ROTATION_STATUS_KEY));
    expect(status?.failedCount).toBe(2);
    expect(status?.rewrapped).toBe(3);
    expect(status?.failed.map((f) => f.id).sort()).toEqual([...bad].sort());
    expect(status?.failed.every((f) => f.code === 'unknown-version' && f.name.startsWith('lost'))).toBe(true);
    for (const id of good) expect((await storage.credentials.get(id))?.sealed.kv).toBe(2);
    // logged by id and label, never a value
    const log = logs.join('\n');
    for (const id of bad) expect(log).toContain(id);
    expect(log).toContain('lost0');
    expect(log).not.toContain(PLAIN);
    expect(log).not.toContain(K1);
    expect(log).not.toContain(K2);
    // the audit trail says the pass ended with unreadable credentials
    expect((await storage.audit.list()).items).toContainEqual(
      expect.objectContaining({ action: 'key.rotate', outcome: 'error' }),
    );
    // it waits before scanning the unreadable ones again, unless the keys change
    expect(await rotateOnce(runtime, NOW + 60_000)).toEqual({ ran: false, reason: 'waiting' });
    const later = await rotateOnce(runtime, NOW + RETRY_AFTER_ATTENTION_MS + 1);
    expect(later.ran && later.status.failedCount).toBe(2);
    // adding the missing key to MB_MASTER_KEY_PREVIOUS starts a new pass at once, and it finishes the job
    const withBoth = await boot(`${K1},${K7}`);
    const fixed = await rotateOnce(withBoth, NOW + RETRY_AFTER_ATTENTION_MS + 60_000);
    expect(fixed).toMatchObject({ ran: true, status: { state: 'complete', failedCount: 0 } });
  });

  it('counts an unreadable credential once even when a run sees it twice', async () => {
    const [bad] = await seedCredentials(1, K7, 'lost');
    const runtime = await boot(K1);
    const twice = {
      version: 1,
      state: 'running',
      currentVersion: 2,
      keys: [1, 2],
      startedAt: NOW,
      updatedAt: NOW,
      rewrapped: 0,
      failedCount: 1,
      failed: [{ id: bad, name: 'lost0', code: 'unknown-version' }],
    };
    await storage.settings.set(ROTATION_STATUS_KEY, JSON.stringify(twice));
    const report = await rotateOnce(runtime, NOW + 1);
    expect(report.ran && report.status.failedCount).toBe(1);
    expect(report.ran && report.status.failed).toHaveLength(1);
  });

  it('shows administrators the status through the admin API', async () => {
    await seedCredentials(1, K7, 'lost');
    const runtime = await boot(K1);
    await rotateOnce(runtime, NOW);
    const owner = await bootstrapOwner(storage, { name: 'Ada', email: 'ada@harbor-lane.example' }, NOW);
    const res = await runtime.app.fetch(
      new Request('https://mcp.example.test/admin/api/v1/key-rotation', {
        headers: { authorization: `Bearer ${owner.token}` },
      }),
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      currentVersion: number;
      knownVersions: number[];
      rotation: { state: string; failed: { id: string; name: string }[] };
    };
    expect(body.currentVersion).toBe(2);
    expect((body as unknown as { onOtherVersion: number }).onOtherVersion).toBe(1);
    expect(body.knownVersions).toEqual([1, 2]);
    expect(body.rotation.state).toBe('attention');
    expect(body.rotation.failed[0]?.name).toBe('lost0');
    expect(JSON.stringify(body)).not.toContain(K2);
  });

  it('purges in the 03:00 UTC run only, rotates in every run, within the query budget', async () => {
    await seedCredentials(ROTATE_PER_RUN + 2, K1);
    await storage.audit.append({ at: NOW - 200 * 86_400_000, kind: 'auth', action: 'x', outcome: 'refused' });
    await storage.bootstrap.issue('c'.repeat(64), NOW - 1);
    const person = await storage.users.create({ name: 'Ada', email: 'ada@example.com', role: 'owner' }, NOW);
    const identity = await storage.identities.bind(
      { userId: person.id, provider: 'oidc', subject: 'sub-ada', email: 'ada@example.com' },
      NOW,
    );
    const session = (expiresAt: number, secretHash: string) =>
      storage.sessions.create(
        {
          userId: person.id,
          identityId: identity.id,
          provider: 'oidc',
          secretHash,
          authenticatedAt: NOW,
          expiresAt,
        },
        NOW,
      );
    const dead = await session(NOW - 1, 'a'.repeat(64));
    const live = await session(NOW + 3_600_000, 'b'.repeat(64));
    const runtime = await boot(K1);
    meter.take();
    await runScheduled(runtime, cron(SCHEDULE_CRON, NOT_PURGE));
    const rotationOnly = meter.take();
    expect(rotationOnly.calls).toBeLessThanOrEqual(2 * ROTATE_PER_RUN + 3);
    expect(await storage.settings.get('bootstrap.code')).toBeDefined(); // not purged by this run
    expect((await storage.audit.list({ limit: 100 })).items.some((a) => a.action === 'x')).toBe(true);
    expect(await storage.sessions.get(dead?.id ?? '')).toBeDefined(); // not purged by this run either
    await runScheduled(runtime, cron(SCHEDULE_CRON, PURGE_SLOT));
    const daily = meter.take();
    // 50 D1 queries per invocation on the Free plan; the daily run stays well below (ADR-0021: 20 + 3 + 2 + 1 + 19 = 45 at most)
    expect(daily.calls).toBeLessThan(50);
    expect(daily.calls).toBeLessThanOrEqual(45);
    expect(await storage.sessions.get(dead?.id ?? '')).toBeUndefined();
    expect(await storage.sessions.get(live?.id ?? '')).toBeDefined();
    expect(await storage.settings.get('bootstrap.code')).toBeUndefined();
    expect((await storage.audit.list({ limit: 100 })).items.some((a) => a.action === 'x')).toBe(false);
    expect(parseStatus(await storage.settings.get(ROTATION_STATUS_KEY))?.state).toBe('complete');
  });

  it('picks one run a day to purge, and purges on any other cron', () => {
    expect(purgesOn(SCHEDULE_CRON, atUtc(PURGE_HOUR_UTC, 0))).toBe(true);
    expect(purgesOn(SCHEDULE_CRON, atUtc(PURGE_HOUR_UTC, 9))).toBe(true);
    expect(purgesOn(SCHEDULE_CRON, atUtc(PURGE_HOUR_UTC, 10))).toBe(false);
    expect(purgesOn(SCHEDULE_CRON, atUtc(PURGE_HOUR_UTC + 1, 0))).toBe(false);
    expect(purgesOn('17 3 * * *', NOT_PURGE)).toBe(true);
  });
});
