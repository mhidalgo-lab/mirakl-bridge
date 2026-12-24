// SPDX-License-Identifier: Apache-2.0
// Boot of one isolate (P3-01): one boot for concurrent requests, no promise handed from one request to another, and a
// growing pause after a failure.

import { env } from 'cloudflare:workers';
import { createLogger } from '@mirakl-bridge/core';
import { describe, expect, it } from 'vitest';
import {
  BOOT_BACKOFF_MS,
  BOOT_WAIT_MS,
  bootRuntime,
  cfConnectingIp,
  IsolateBoot,
  type WorkerRuntime,
} from '../src/boot.ts';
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

  it('never lets a late, stale boot overwrite a newer result', async () => {
    const c = clock();
    let boots = 0;
    let failFirst: ((e: Error) => void) | undefined;
    const isolate = new IsolateBoot(
      async () => {
        boots++;
        if (boots === 1)
          return new Promise<WorkerRuntime>((_, reject) => {
            failFirst = reject;
          });
        return fakeRuntime;
      },
      { now: c.now, sleep: c.sleep, log: () => {} },
    );
    const first = isolate.get({}); // slow; the next request gives up waiting and boots by itself
    expect((await isolate.get({})).ok).toBe(true);
    failFirst?.(new Error('late failure'));
    expect((await first).ok).toBe(false); // its own request still learns it failed
    expect(isolate.state.kind).toBe('ready'); // but the isolate keeps the newer, good runtime
    expect((await isolate.get({})).ok).toBe(true);
    expect(boots).toBe(2);
  });

  it('remembers a failure with a growing pause and logs the reason without values', async () => {
    const c = clock();
    const lines: string[] = [];
    let boots = 0;
    const isolate = new IsolateBoot(
      async () => {
        boots++;
        throw new Error(`row value mbd_${'A'.repeat(43)} from storage`);
      },
      { now: c.now, sleep: c.sleep, log: (m) => lines.push(m) },
    );
    expect(await isolate.get({})).toEqual({ ok: false, retryAfterMs: BOOT_BACKOFF_MS });
    expect(await isolate.get({})).toMatchObject({ ok: false });
    expect(boots).toBe(1); // inside the pause: no new attempt
    c.advance(BOOT_BACKOFF_MS);
    expect(await isolate.get({})).toEqual({ ok: false, retryAfterMs: 2 * BOOT_BACKOFF_MS });
    expect(boots).toBe(2);
    expect(lines.join('\n')).not.toContain('mbd_AAAA'); // redacted like every log line
    expect(lines[0]).toContain('could not start (Error: row value');
  });

  it('reports a configuration problem by setting name', async () => {
    const lines: string[] = [];
    const isolate = new IsolateBoot((e) => bootRuntime(e), { log: (m) => lines.push(m) });
    const bad: WorkerEnv = { ...(env as unknown as WorkerEnv), MB_MASTER_KEY: 'v1:short-and-wrong-k3y' };
    expect((await isolate.get(bad)).ok).toBe(false);
    expect(lines.join('\n')).toMatch(/MB_MASTER_KEY/);
    expect(lines.join('\n')).not.toContain('short-and-wrong-k3y');
  });

  it('warns at boot when no enabled provider satisfies a sign-in setting (ADR-0039)', async () => {
    const lines: string[] = [];
    await bootRuntime(
      {
        ...(env as unknown as WorkerEnv),
        MB_GITHUB_CLIENT_ID: 'id',
        MB_GITHUB_CLIENT_SECRET: 'not-a-real-secret',
        MB_REAUTH_REQUIRE_PROOF: 'true',
      } as WorkerEnv,
      { logger: createLogger({ level: 'warn', sink: (l) => lines.push(l) }) },
    );
    expect(lines.join('\n')).toContain('no enabled provider can prove a recent sign-in');
  });

  it('boots for real on the test D1 database and migrates it', async () => {
    const runtime = await bootRuntime(env as unknown as WorkerEnv);
    expect(await runtime.storage.schemaVersion()).toBeGreaterThan(0);
    expect(runtime.deps.queueAcrossRequests).toBe(false);
  });
});

describe('cfConnectingIp', () => {
  it('reads the address Cloudflare sets, and nothing else', () => {
    const r = (h: Record<string, string>) => new Request('https://x.example.test/', { headers: h });
    expect(cfConnectingIp(r({ 'cf-connecting-ip': ' 203.0.113.9 ' }))).toBe('203.0.113.9');
    expect(
      cfConnectingIp(r({ 'x-forwarded-for': '198.51.100.1', 'x-real-ip': '198.51.100.2' })),
    ).toBeUndefined();
    expect(cfConnectingIp(r({ 'cf-connecting-ip': '' }))).toBeUndefined();
  });
});
