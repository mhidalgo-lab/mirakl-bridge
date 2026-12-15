// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { checkInstances } from '../src/index.ts';
import { harness } from './helpers.ts';

describe('checkInstances', () => {
  it('is empty for a policy-conformant store', async () => {
    const h = await harness();
    expect(await checkInstances(h.deps)).toEqual([]);
  });

  it('names every stored instance that breaks the server policy, never echoing its URL', async () => {
    const h = await harness();
    await h.storage.instances.create(
      { name: 'custom', apiBase: 'https://shop.example.org/api' },
      h.clock.now(),
    );
    await h.storage.instances.create({ name: 'ip', apiBase: 'https://10.0.0.5/api' }, h.clock.now());
    await h.storage.instances.create({ name: 'loop', apiBase: 'http://127.0.0.1:9/api' }, h.clock.now());
    await h.storage.instances.create(
      {
        name: 'odd-auth',
        apiBase: 'https://odd.mirakl.net/api',
        tokenUrl: 'https://auth.example.org/oauth/token',
      },
      h.clock.now(),
    );
    const problems = await checkInstances(h.deps);
    const names = ['custom', 'ip', 'loop', 'odd-auth'];
    for (const n of names)
      expect(
        problems.some((p) => p.startsWith(`instance "${n}":`)),
        n,
      ).toBe(true);
    expect(problems.join('\n')).not.toContain('10.0.0.5');

    const relaxed = {
      ...h.deps,
      config: {
        ...h.deps.config,
        allowedInstanceDomains: ['example.org'],
        allowPrivateAddresses: true,
        testMode: true,
      },
    };
    expect((await checkInstances(relaxed)).filter((p) => p.includes('"custom"'))).toEqual([]);
    expect((await checkInstances(relaxed)).filter((p) => p.includes('"loop"'))).toEqual([]);
  });

  it('asks the host whether a name resolves to a private address', async () => {
    const h = await harness();
    const asked: string[] = [];
    const deps = {
      ...h.deps,
      resolvesToPrivate: async (host: string) => {
        asked.push(host);
        return true;
      },
    };
    const problems = await checkInstances(deps);
    expect(asked).toEqual(['harbor-lane.mirakl.net']);
    expect(problems[0]).toContain('private address');
  });

  it('pages through every instance', async () => {
    const h = await harness();
    for (let i = 0; i < 120; i++)
      await h.storage.instances.create(
        { name: `i${i}`, apiBase: `https://i${i}.example.org/api` },
        h.clock.now(),
      );
    expect((await checkInstances(h.deps)).length).toBe(120);
  });

  it('refuses at request time a workspace whose instance is outside the policy', async () => {
    const h = await harness({ apiBase: 'https://shop.example.org/api' });
    const s = await h.seed();
    const res = await h.mcp(`/w/${s.slug}/mcp`, s.token, { jsonrpc: '2.0', id: 1, method: 'ping' });
    expect(res.status).toBe(503);
    expect(JSON.parse(await res.text()).error.code).toBe('MB_WORKSPACE_UNAVAILABLE');
    expect(h.fake.requests).toHaveLength(0);
  });
});
