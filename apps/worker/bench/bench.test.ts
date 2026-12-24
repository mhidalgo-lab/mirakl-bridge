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
import { FakeMirakl, WorstCaseMirakl } from '../../../packages/core/test/harness/index.ts';
import { FIXED_NOW, harness } from '../../../packages/http-app/test/helpers.ts';
import { type BenchCase, benchCases, worstCases } from './cases.ts';

const BASELINE = fileURLToPath(new URL('./baseline.json', import.meta.url));
const ROUNDS = Number(process.env['BENCH_ROUNDS'] ?? 15);
const WARMUP = 3;
/** What a fake answer takes while a request chain is measured, so that requests sent side by side overlap. */
const CHAIN_LATENCY_MS = 5;
/** Longer than the server keeps reference data and shop names (10 minutes). */
const COLD_MS = 601_000;
/** CPU fails only above baseline × factor + slack (shared CI runners are noisy; counts are the precise check). */
const CPU_FACTOR = 3;
const CPU_SLACK_MS = 3;

export interface ToolCost {
  readonly upstream: number;
  readonly dbCalls: number;
  readonly cpuMs: number;
}
/** What `BENCH_JSON=<file>` writes, for `scripts/performance-reference.ts`. */
export interface Measured extends ToolCost {
  readonly tool: string;
  /** Longest chain of upstream requests that wait for each other, one call may have `MB_CONCURRENCY` in flight. */
  readonly depth: number;
  /** The same with one in flight: every request waits for the one before. */
  readonly depthOneByOne: number;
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

/** One team server in front of the fake marketplace; `concurrency` is `MB_CONCURRENCY`. */
async function server(concurrency: number) {
  const fake = new FakeMirakl();
  const plain = new WorstCaseMirakl({ now: FIXED_NOW, pages: false }, fake);
  const full = new WorstCaseMirakl({ now: FIXED_NOW }, fake);
  let upstream = plain;
  const driver = countingDriver(openSqliteDriver(':memory:'));
  const h = await harness({
    storage: createSqlStorage(driver),
    limits: { callBudget: 20 },
    config: { concurrency },
    // As the Worker reads: no in-process queue, and its smaller bound on what is read ahead.
    queueAcrossRequests: false,
    fetch: (url, init) => upstream.fetch(url, init),
  });
  const seeded = await h.seed();
  let id = 0;
  const call = async (c: BenchCase): Promise<string> => {
    // A fresh minute: per-operation pacing is not what is measured.
    h.clock.advance(c.cold === true ? COLD_MS : 61_000);
    const res = await h.mcp(`/w/${seeded.slug}/mcp`, seeded.token, {
      jsonrpc: '2.0',
      id: ++id,
      method: 'tools/call',
      params: { name: c.tool, arguments: c.args },
    });
    return res.text();
  };
  const cases = [
    ...benchCases(h.clock.now()).map((c) => ({ ...c, on: plain })),
    ...worstCases(FIXED_NOW).map((c) => ({ ...c, on: full })),
  ];
  /** The longest request chain of one call of a case. */
  const chain = async (c: (typeof cases)[number]): Promise<number> => {
    upstream = c.on;
    c.on.reset();
    c.on.latencyMs = CHAIN_LATENCY_MS;
    const body = await call(c);
    c.on.latencyMs = 0;
    if (!body.includes('"result"') || body.includes('"isError":true'))
      throw new Error(`bench case ${c.name ?? c.tool} did not succeed: ${body.slice(0, 300)}`);
    return c.on.depth;
  };
  return { cases, call, chain, driver };
}

async function measure(): Promise<Record<string, Measured>> {
  const oneByOne = await server(1);
  const depthOneByOne = new Map<string, number>();
  for (const c of oneByOne.cases) depthOneByOne.set(c.name ?? c.tool, await oneByOne.chain(c));

  const s = await server(3);
  // Warm every path first (JIT, caches), so the first tool measured is not charged for it.
  for (let i = 0; i < WARMUP; i++) for (const c of s.cases) await s.chain(c);
  const out: Record<string, Measured> = {};
  for (const c of s.cases) {
    const name = c.name ?? c.tool;
    const depth = await s.chain(c);
    c.on.reset();
    const db0 = s.driver.calls;
    const cpu0 = cpuUsage();
    for (let i = 0; i < ROUNDS; i++) await s.call(c);
    const cpu = cpuUsage(cpu0);
    out[name] = {
      tool: c.tool,
      upstream: c.on.spans.length / ROUNDS,
      dbCalls: (s.driver.calls - db0) / ROUNDS,
      cpuMs: Math.round(((cpu.user + cpu.system) / 1000 / ROUNDS) * 100) / 100,
      depth,
      depthOneByOne: depthOneByOne.get(name) as number,
    };
  }
  return out;
}

it('stays within the baseline', async () => {
  const measured = await measure();
  const json = process.env['BENCH_JSON'];
  if (json !== undefined) writeFileSync(json, `${JSON.stringify(measured, null, 2)}\n`);
  process.stdout.write(
    `${Object.entries(measured)
      .map(
        ([tool, c]) =>
          `${tool.padEnd(42)} upstream ${c.upstream}  depth ${c.depthOneByOne} -> ${c.depth}  storage ${c.dbCalls}  cpu ${c.cpuMs} ms`,
      )
      .join('\n')}\n`,
  );
  if (process.env['BENCH_UPDATE'] === '1') {
    const baseline: Baseline = {
      note: 'Per tool call, steady state, against the fake marketplace. Counts must not grow; see bench.test.ts.',
      tools: Object.fromEntries(
        Object.entries(measured).map(([name, { upstream, dbCalls, cpuMs }]) => [
          name,
          { upstream, dbCalls, cpuMs },
        ]),
      ),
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
