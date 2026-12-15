// SPDX-License-Identifier: Apache-2.0
// pnpm bench:worker (P3-09) — what one tool call costs the team server (P3-09): upstream requests, storage round trips (each is
// one D1 query on the Worker) and CPU time, for every tool, against the fake marketplace. The counts are exact and must
// not grow; CPU is noisy on shared runners, so it only fails far above the baseline. `BENCH_UPDATE=1 pnpm bench:worker`
// rewrites the baseline (apps/worker/bench/baseline.json); commit it with the reason. Runs on Node under its own vitest
// config (apps/worker/bench/vitest.config.ts), so every package resolves to its source as in the tests.
import { readFileSync, writeFileSync } from 'node:fs';
import { cpuUsage } from 'node:process';
import { fileURLToPath } from 'node:url';
import { createSqlStorage, type SqlDriver } from '@mirakl-bridge/storage';
import { openSqliteDriver } from '@mirakl-bridge/storage-sqlite';
import { expect, it } from 'vitest';
import { harness } from '../../../packages/http-app/test/helpers.ts';
import { benchCases } from './cases.ts';

const BASELINE = fileURLToPath(new URL('./baseline.json', import.meta.url));
const ROUNDS = Number(process.env['BENCH_ROUNDS'] ?? 15);
const WARMUP = 3;
/** CPU fails only above baseline × factor + slack (shared CI runners are noisy; counts are the precise check). */
const CPU_FACTOR = 3;
const CPU_SLACK_MS = 3;

export interface ToolCost {
  readonly upstream: number;
  readonly dbCalls: number;
  readonly cpuMs: number;
}
type Baseline = { readonly note: string; readonly tools: Record<string, ToolCost> };

function countingDriver(inner: SqlDriver): SqlDriver & { calls: number } {
  const d = {
    calls: 0,
    all: (s: Parameters<SqlDriver['all']>[0]) => {
      d.calls++;
      return inner.all(s);
    },
    run: (s: Parameters<SqlDriver['run']>[0]) => {
      d.calls++;
      return inner.run(s);
    },
    batch: (s: Parameters<SqlDriver['batch']>[0]) => {
      d.calls++;
      return inner.batch(s);
    },
    close: () => inner.close(),
  };
  return d;
}

async function measure(): Promise<Record<string, ToolCost>> {
  const driver = countingDriver(openSqliteDriver(':memory:'));
  const h = await harness({ storage: createSqlStorage(driver), limits: { callBudget: 20 } });
  const seeded = await h.seed();
  const out: Record<string, ToolCost> = {};
  let id = 0;
  const call = async (tool: string, args: unknown): Promise<string> => {
    h.clock.advance(61_000); // a fresh minute: per-operation pacing is not what is measured
    const res = await h.mcp(`/w/${seeded.slug}/mcp`, seeded.token, {
      jsonrpc: '2.0',
      id: ++id,
      method: 'tools/call',
      params: { name: tool, arguments: args },
    });
    return res.text();
  };
  const cases = benchCases(h.clock.now());
  // Warm every path first (JIT, caches), so the first tool measured is not charged for it.
  for (let i = 0; i < WARMUP; i++) for (const c of cases) await call(c.tool, c.args);
  for (const c of cases) {
    const body = await call(c.tool, c.args);
    if (!body.includes('"result"') || body.includes('"isError":true'))
      throw new Error(`bench case ${c.tool} did not succeed: ${body.slice(0, 300)}`);
    const req0 = h.fake.requests.length;
    const db0 = driver.calls;
    const cpu0 = cpuUsage();
    for (let i = 0; i < ROUNDS; i++) await call(c.tool, c.args);
    const cpu = cpuUsage(cpu0);
    out[c.tool] = {
      upstream: (h.fake.requests.length - req0) / ROUNDS,
      dbCalls: (driver.calls - db0) / ROUNDS,
      cpuMs: Math.round(((cpu.user + cpu.system) / 1000 / ROUNDS) * 100) / 100,
    };
  }
  return out;
}

it('stays within the baseline', async () => {
  const measured = await measure();
  process.stdout.write(
    `${Object.entries(measured)
      .map(
        ([tool, c]) => `${tool.padEnd(26)} upstream ${c.upstream}  storage ${c.dbCalls}  cpu ${c.cpuMs} ms`,
      )
      .join('\n')}\n`,
  );
  if (process.env['BENCH_UPDATE'] === '1') {
    const baseline: Baseline = {
      note: 'Per tool call, steady state, against the fake marketplace. Counts must not grow; see bench.test.ts.',
      tools: measured,
    };
    writeFileSync(BASELINE, `${JSON.stringify(baseline, null, 2)}\n`);
    return;
  }
  const baseline = JSON.parse(readFileSync(BASELINE, 'utf8')) as Baseline;
  const problems: string[] = [];
  for (const [tool, now] of Object.entries(measured)) {
    const was = baseline.tools[tool];
    if (was === undefined) {
      problems.push(`${tool}: no baseline (run BENCH_UPDATE=1 pnpm bench:worker and commit it)`);
      continue;
    }
    if (now.upstream > was.upstream)
      problems.push(`${tool}: upstream requests ${was.upstream} → ${now.upstream}`);
    if (now.dbCalls > was.dbCalls)
      problems.push(`${tool}: storage round trips ${was.dbCalls} → ${now.dbCalls}`);
    if (now.cpuMs > was.cpuMs * CPU_FACTOR + CPU_SLACK_MS)
      problems.push(`${tool}: CPU ${was.cpuMs} ms → ${now.cpuMs} ms (more than ${CPU_FACTOR}× the baseline)`);
  }
  for (const tool of Object.keys(baseline.tools))
    if (measured[tool] === undefined) problems.push(`${tool}: in the baseline but not measured`);
  expect(problems).toEqual([]);
});
