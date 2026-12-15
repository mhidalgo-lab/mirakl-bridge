// SPDX-License-Identifier: Apache-2.0
// Boot of one isolate (P3-01): one boot for concurrent requests, no promise handed from one request to another, and a
// growing pause after a failure.
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { BOOT_BACKOFF_MS, BOOT_WAIT_MS, bootRuntime, IsolateBoot, type WorkerRuntime } from '../src/boot.ts';
import type { WorkerEnv } from '../src/env.ts';

const fakeRuntime = { config: {} } as unknown as WorkerRuntime;

function clock() {
  let now = 1_000_000;
  return {
    now: () => now,
    sleep: async (ms: number) => {
      now += ms;
      await Promise.resolve();
    },
    advance: (ms: number) => {
      now += ms;
    },
  };
}

describe('IsolateBoot', () => {
  it('boots once for requests that arrive while it boots, and keeps the result', async () => {
    const c = clock();
    let boots = 0;
    let finish: (() => void) | undefined;
    const isolate = new IsolateBoot(
      async () => {
        boots++;
        await new Promise<void>((resolve) => {
          finish = resolve;
        });
        return fakeRuntime;
      },
      {
        now: c.now,
        sleep: async (ms) => {
          // The waiting request polls; let the first boot finish while it does.
          finish?.();
          await c.sleep(ms);
        },
        log: () => {},
      },
    );
    const first = isolate.get({});
    const second = isolate.get({});
    const [a, b] = await Promise.all([first, second]);
    expect(a).toEqual({ ok: true, runtime: fakeRuntime });
    expect(b).toEqual({ ok: true, runtime: fakeRuntime });
    expect(boots).toBe(1);
    expect((await isolate.get({})).ok).toBe(true);
    expect(boots).toBe(1);
  });

  it('boots by itself when another boot takes longer than the wait (a lost request)', async () => {
    const c = clock();
    let boots = 0;
    const isolate = new IsolateBoot(
      async () => {
        boots++;
        if (boots === 1) return new Promise<WorkerRuntime>(() => {}); // never settles
        return fakeRuntime;
      },
      { now: c.now, sleep: c.sleep, log: () => {} },
    );
    void isolate.get({});
    const second = await isolate.get({});
    expect(second.ok).toBe(true);
    expect(boots).toBe(2);
    expect(c.now()).toBeGreaterThanOrEqual(1_000_000 + BOOT_WAIT_MS);
  });

  it('remembers a failure with a growing pause and logs the reason without values', async () => {
    const c = clock();
    const lines: string[] = [];
    let boots = 0;
    const isolate = new IsolateBoot(
      async () => {
        boots++;
        throw new Error('row value s3cr3t from storage');
      },
      { now: c.now, sleep: c.sleep, log: (m) => lines.push(m) },
    );
    expect(await isolate.get({})).toEqual({ ok: false, retryAfterMs: BOOT_BACKOFF_MS });
    expect(await isolate.get({})).toMatchObject({ ok: false });
    expect(boots).toBe(1); // inside the pause: no new attempt
    c.advance(BOOT_BACKOFF_MS);
    expect(await isolate.get({})).toEqual({ ok: false, retryAfterMs: 2 * BOOT_BACKOFF_MS });
    expect(boots).toBe(2);
    expect(lines.join('\n')).not.toContain('s3cr3t');
    expect(lines[0]).toContain('could not start (Error)');
  });

  it('reports a configuration problem by setting name', async () => {
    const lines: string[] = [];
    const isolate = new IsolateBoot((e) => bootRuntime(e), { log: (m) => lines.push(m) });
    const bad: WorkerEnv = { ...(env as unknown as WorkerEnv), MB_MASTER_KEY: 'v1:short-and-wrong-k3y' };
    expect((await isolate.get(bad)).ok).toBe(false);
    expect(lines.join('\n')).toMatch(/MB_MASTER_KEY/);
    expect(lines.join('\n')).not.toContain('short-and-wrong-k3y');
  });

  it('boots for real on the test D1 database and migrates it', async () => {
    const runtime = await bootRuntime(env as unknown as WorkerEnv);
    expect(await runtime.storage.schemaVersion()).toBeGreaterThan(0);
    expect(runtime.deps.queueAcrossRequests).toBe(false);
  });
});
