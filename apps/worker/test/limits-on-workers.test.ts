// SPDX-License-Identifier: Apache-2.0
// On Workers no request queues in-process behind another (UNQUEUED_LIMITERS); the per-credential concurrency cap is the
// shared gate's leases in D1. A burst larger than the cap never has more upstream requests in flight than the cap, and
// waiting calls go through once a lease frees up.
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { FakeMirakl } from '../../../packages/core/test/harness/index.ts';
import { bootRuntime } from '../src/boot.ts';
import type { WorkerEnv } from '../src/env.ts';
import { purgeOnce } from '../src/scheduled.ts';
import { mcpRequest, rpcResult, seedWorld } from './world.ts';

describe('concurrency cap on Workers', () => {
  it('keeps a burst within the cap through D1 leases', async () => {
    const world = await seedWorld();
    const fake = new FakeMirakl();
    let inFlight = 0;
    let most = 0;
    const slow = async (url: string, init: RequestInit): Promise<Response> => {
      inFlight++;
      most = Math.max(most, inFlight);
      try {
        await new Promise((resolve) => setTimeout(resolve, 150));
        return await fake.fetch(url, init);
      } finally {
        inFlight--;
      }
    };
    const runtime = await bootRuntime(
      { ...(env as unknown as WorkerEnv), MB_CONCURRENCY: '2' },
      { fetch: slow },
    );
    expect(runtime.deps.queueAcrossRequests).toBe(false);
    const results = await Promise.all(
      Array.from({ length: 5 }, async (_, i) =>
        rpcResult(
          await runtime.app.fetch(
            mcpRequest(world, { method: 'tools/call', params: { name: 'list_shops', arguments: {} } }, i + 1),
          ),
        ),
      ),
    );
    expect(most).toBeLessThanOrEqual(2);
    for (const r of results) expect((r.result as { isError?: boolean }).isError).not.toBe(true);
  });
});

describe('scheduled purge bounds', () => {
  it('stops after the run’s batches, says more is left, and finishes on the next run', async () => {
    const world = await seedWorld();
    const runtime = await bootRuntime(env as unknown as WorkerEnv);
    const old = Date.now() - 400 * 86_400_000;
    for (let i = 0; i < 25; i++)
      await world.storage.audit.append({ at: old + i, kind: 'auth', action: 'refused', outcome: 'refused' });
    const first = await purgeOnce(runtime, Date.now(), { batch: 10, maxBatches: 2 });
    expect(first).toMatchObject({ auditDeleted: 20, more: true });
    const second = await purgeOnce(runtime, Date.now(), { batch: 10, maxBatches: 2 });
    expect(second).toMatchObject({ auditDeleted: 5, more: false });
  });

  it('purges expired sessions in at most three batches a run (the ADR-0021 budget)', async () => {
    const world = await seedWorld();
    const runtime = await bootRuntime(env as unknown as WorkerEnv);
    const now = Date.now();
    const person = await world.storage.users.create(
      { name: 'Ada', email: 'ada@example.com', role: 'owner' },
      now,
    );
    const identity = await world.storage.identities.bind(
      { userId: person.id, provider: 'oidc', subject: 'sub-ada', email: 'ada@example.com' },
      now,
    );
    // The per-person cap would end the oldest, so make them for one person with the cap lifted above what is made.
    for (let i = 0; i < 8; i++)
      await world.storage.sessions.create(
        {
          userId: person.id,
          identityId: identity.id,
          provider: 'oidc',
          secretHash: String(i).repeat(64),
          authenticatedAt: now - 10_000,
          expiresAt: now - 1,
        },
        now - 10_000,
        { maxPerUser: 100 },
      );
    const first = await purgeOnce(runtime, now, { batch: 2, maxBatches: 10 });
    expect(first).toMatchObject({ sessionsDeleted: 6, more: true });
    const second = await purgeOnce(runtime, now, { batch: 2, maxBatches: 10 });
    expect(second).toMatchObject({ sessionsDeleted: 2, more: false });
  });

  it('purges dead tokens in at most two batches a run (the ADR-0021 budget), and keeps live and recent ones', async () => {
    const world = await seedWorld();
    const runtime = await bootRuntime(env as unknown as WorkerEnv);
    const now = Date.now();
    const person = await world.storage.users.create(
      { name: 'Ada', email: 'tok@example.com', role: 'owner' },
      now,
    );
    const retentionMs = runtime.config.app.auditRetentionDays * 86_400_000;
    const space = { id: world.workspaceId };
    const make = async (i: number, expiresAt: number) =>
      world.storage.tokens.create(
        {
          kind: 'device',
          userId: person.id,
          workspaceId: space.id,
          name: `t${i}`,
          hash: String(i).padStart(64, 'f'),
          expiresAt,
        },
        now - retentionMs * 3,
      );
    for (let i = 0; i < 6; i++) await make(i, now - retentionMs - 1_000); // expired before the window
    const live = await make(10, now + 86_400_000);
    const recent = await make(11, now - 1_000);
    const first = await purgeOnce(runtime, now, { batch: 2, maxBatches: 10 });
    expect(first).toMatchObject({ tokensDeleted: 4, more: true });
    const second = await purgeOnce(runtime, now, { batch: 2, maxBatches: 10 });
    expect(second).toMatchObject({ tokensDeleted: 2, more: false });
    expect(await world.storage.tokens.get(live.id)).toBeDefined();
    expect(await world.storage.tokens.get(recent.id)).toBeDefined();
  });
});
