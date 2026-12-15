// SPDX-License-Identifier: Apache-2.0
// Local profiling aid (not part of the CI bench): PROFILE=1 pnpm bench:worker -- profile.test.ts writes a V8 CPU profile.
import { writeFileSync } from 'node:fs';
import { Session } from 'node:inspector/promises';
import { it } from 'vitest';
import { harness } from '../../../packages/http-app/test/helpers.ts';
import { benchCases } from './cases.ts';

it.runIf(process.env['PROFILE'] === '1')('profiles tool calls', async () => {
  const h = await harness({ limits: { callBudget: 20 } });
  const seeded = await h.seed();
  let id = 0;
  const cases = benchCases(h.clock.now());
  const call = async (tool: string, args: unknown) => {
    h.clock.advance(61_000);
    const res = await h.mcp(`/w/${seeded.slug}/mcp`, seeded.token, {
      jsonrpc: '2.0',
      id: ++id,
      method: 'tools/call',
      params: { name: tool, arguments: args },
    });
    await res.text();
  };
  for (let i = 0; i < 3; i++) for (const c of cases) await call(c.tool, c.args);
  const s = new Session();
  s.connect();
  await s.post('Profiler.enable');
  await s.post('Profiler.setSamplingInterval', { interval: 50 });
  await s.post('Profiler.start');
  for (let i = 0; i < 10; i++) for (const c of cases) await call(c.tool, c.args);
  const { profile } = await s.post('Profiler.stop');
  writeFileSync(process.env['PROFILE_OUT'] ?? 'profile.cpuprofile', JSON.stringify(profile));
});
