// SPDX-License-Identifier: Apache-2.0
// The staging bench Worker (P3-09): the real Worker, except that Mirakl is the fake marketplace of the core harness,
// running inside the Worker, so CPU time is measured on Cloudflare without any real marketplace. Never deploy it next to
// real data: `POST /__bench/seed` (guarded by the BENCH_TOKEN secret) empties nothing but writes a fake workspace.
import { credentialAad, hashToken, loadKeyring, newToken, seal } from '@mirakl-bridge/auth';
import { newId } from '@mirakl-bridge/storage';
import {
  FAKE_API_BASE,
  FAKE_OPERATOR_KEY,
  FakeMirakl,
  WorstCaseMirakl,
} from '../../../packages/core/test/harness/index.ts';
import { bootRuntime, IsolateBoot } from '../src/boot.ts';
import type { WorkerEnv } from '../src/env.ts';
import { notReady } from '../src/index.ts';

// The exact limiter's class, for a bench deployment that binds it (`LIMITER`, P3-11).
export { CredentialLimiter } from '../src/limiter.ts';

const GROUPS = [
  'core',
  'orders',
  'offers',
  'shops',
  'catalog',
  'imports',
  'diagnostics',
  'messages',
  'reports',
];

/**
 * Worst-case answers (P9-03, `BENCH_WORST`) kept by URL without its dates: building full pages costs far more CPU than
 * serving them, and that cost is the fake's, not the server's.
 */
const built = new Map<string, { body: string; type: string }>();
async function worstFetch(url: string, init?: RequestInit): Promise<Response> {
  const at = new URL(url);
  for (const name of [...at.searchParams.keys()]) if (/date|since/.test(name)) at.searchParams.delete(name);
  let hit = built.get(at.href);
  if (hit === undefined) {
    const res = await new WorstCaseMirakl({ now: Date.now() }).fetch(url, init);
    if (!res.ok) return res;
    hit = { body: await res.text(), type: res.headers.get('content-type') ?? 'application/json' };
    built.set(at.href, hit);
  }
  return new Response(hit.body, { headers: { 'content-type': hit.type } });
}

/** A fresh fake per upstream request: the fake keeps every request it sees, which would grow without bound. */
const isolate = new IsolateBoot((env) =>
  bootRuntime(env, {
    fetch: env['BENCH_WORST'] === 'true' ? worstFetch : (url, init) => new FakeMirakl().fetch(url, init),
  }),
);

async function seed(
  env: WorkerEnv,
  storage: Awaited<ReturnType<typeof bootRuntime>>['storage'],
): Promise<Response> {
  const now = Date.now();
  const keyring = await loadKeyring({ current: String(env['MB_MASTER_KEY']) });
  const instance = await storage.instances.create({ name: `bench-${now}`, apiBase: FAKE_API_BASE }, now);
  const credentialId = newId('crd');
  await storage.credentials.create(
    {
      id: credentialId,
      instanceId: instance.id,
      name: 'bench',
      role: 'operator',
      authKind: 'bearer',
      sealed: await seal(
        keyring,
        FAKE_OPERATOR_KEY,
        credentialAad({ id: credentialId, instanceId: instance.id, role: 'operator' }),
      ),
      hint: '…',
    },
    now,
  );
  const slug = `bench-${now}`;
  const workspace = await storage.workspaces.create(
    {
      slug,
      name: slug,
      mode: 'stored',
      instanceId: instance.id,
      credentialId,
      role: 'operator',
      groups: GROUPS,
      customerData: false,
      accounting: false,
    },
    now,
  );
  const user = await storage.users.create(
    { name: 'Bench', email: `bench-${now}@example.test`, role: 'member' },
    now,
  );
  await storage.grants.create(
    { workspaceId: workspace.id, userId: user.id, groups: GROUPS, customerData: false, accounting: false },
    now,
  );
  const token = newToken('device');
  await storage.tokens.create(
    {
      kind: 'device',
      userId: user.id,
      workspaceId: workspace.id,
      name: 'bench',
      hash: await hashToken(token),
      expiresAt: now + 86_400_000,
    },
    now,
  );
  return Response.json({ slug, token });
}

/** Compares two strings in constant time (their SHA-256 digests, byte by byte). */
async function sameSecret(given: string, expected: string): Promise<boolean> {
  const digest = async (v: string) =>
    new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(v)));
  const [a, b] = await Promise.all([digest(given), digest(expected)]);
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= (a[i] as number) ^ (b[i] as number);
  return diff === 0;
}

export default {
  async fetch(request: Request, env: WorkerEnv): Promise<Response> {
    const boot = await isolate.get(env);
    if (!boot.ok) return notReady(boot.retryAfterMs);
    const url = new URL(request.url);
    if (url.pathname === '/__bench/seed') {
      const expected = typeof env['BENCH_TOKEN'] === 'string' ? env['BENCH_TOKEN'] : '';
      if (
        request.method !== 'POST' ||
        expected.length < 32 ||
        !(await sameSecret(request.headers.get('x-bench-token') ?? '', expected))
      )
        return new Response('not found', { status: 404 });
      return seed(env, boot.runtime.storage);
    }
    return boot.runtime.app.fetch(request, env);
  },
};
