// SPDX-License-Identifier: Apache-2.0
// node apps/worker/bench/workerd.ts [--calls N] [--only <regex>] [--json <file>] — CPU of one tool call under the local workerd (P9-03).
// Runs the staging bench Worker (bench/entry.ts) with `wrangler dev` and a local D1, then reads the CPU time of the
// workerd process from /proc (Linux only) around the calls of each case. The figure includes the local D1, which runs
// inside workerd, and the fake marketplace: it is not the CPU Cloudflare bills. Use it to compare two versions of the
// code on one machine, alternating runs; staging.ts measures a deployed Worker. Deploys nothing.
import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { type BenchCase, benchCases, worstCases } from './cases.ts';

const { values } = parseArgs({
  options: { calls: { type: 'string', default: '30' }, only: { type: 'string' }, json: { type: 'string' } },
});
const only = new RegExp(values.only ?? '');
const CALLS = Number(values.calls);
const WARMUP = 5;
/** Calls on one seeded credential: its pacing share per operation is 30 a minute, and a report asks one several times. */
const PER_CREDENTIAL = 5;
const worker = fileURLToPath(new URL('..', import.meta.url));
const tickMs = 1000 / Number(execFileSync('getconf', ['CLK_TCK'], { encoding: 'utf8' }));

const freePort = (): Promise<number> =>
  new Promise((resolve) => {
    const server = createServer().listen(0, '127.0.0.1', () => {
      const { port } = server.address() as { port: number };
      server.close(() => resolve(port));
    });
  });

/** utime + stime, in ms, of every workerd process below `root`. */
function workerdCpu(root: number): number {
  const stats = readdirSync('/proc')
    .filter((d) => /^\d+$/.test(d))
    .flatMap((pid) => {
      try {
        const raw = readFileSync(`/proc/${pid}/stat`, 'utf8');
        const name = raw.slice(raw.indexOf('(') + 1, raw.lastIndexOf(')'));
        const f = raw.slice(raw.lastIndexOf(')') + 2).split(' ');
        return [
          { pid: Number(pid), name, parent: Number(f[1]), ms: (Number(f[11]) + Number(f[12])) * tickMs },
        ];
      } catch {
        return [];
      }
    });
  const below = new Set([root]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const s of stats)
      if (below.has(s.parent) && !below.has(s.pid)) {
        below.add(s.pid);
        grew = true;
      }
  }
  return stats.filter((s) => below.has(s.pid) && s.name.startsWith('workerd')).reduce((n, s) => n + s.ms, 0);
}

async function session(worst: boolean, cases: readonly BenchCase[]): Promise<Record<string, number>> {
  const dir = mkdtempSync(join(tmpdir(), 'mb-bench-'));
  const port = await freePort();
  const url = `http://127.0.0.1:${port}`;
  const benchToken = randomBytes(32).toString('hex');
  const config = join(dir, 'wrangler.json');
  writeFileSync(
    config,
    JSON.stringify({
      name: 'mirakl-bridge-bench',
      main: join(worker, 'bench/entry.ts'),
      compatibility_date: '2026-12-01',
      d1_databases: [{ binding: 'DB', database_name: 'bench', database_id: '0'.repeat(32) }],
      vars: {
        MB_PUBLIC_URL: url,
        MB_PLAN: 'paid',
        MB_LOG_LEVEL: 'error',
        MB_MASTER_KEY: `v1:${randomBytes(32).toString('base64url')}`,
        BENCH_TOKEN: benchToken,
        BENCH_WORST: String(worst),
      },
    }),
  );
  const dev: ChildProcess = spawn(
    'npx',
    ['wrangler', 'dev', '--config', config, '--port', String(port), '--ip', '127.0.0.1', '--persist-to', dir],
    {
      cwd: worker,
      detached: true,
      stdio: ['ignore', 'ignore', 'inherit'],
      env: { ...process.env, CI: 'true' },
    },
  );
  const stop = (): void => {
    try {
      process.kill(-(dev.pid as number), 'SIGTERM');
    } catch {
      // already gone
    }
  };
  process.once('exit', stop);
  try {
    for (let i = 0; ; i++) {
      const up = await fetch(`${url}/healthz`)
        .then((r) => r.ok)
        .catch(() => false);
      if (up) break;
      if (i > 120) throw new Error('wrangler dev did not answer');
      await new Promise((done) => setTimeout(done, 500));
    }
    const seed = async (): Promise<{ slug: string; token: string }> => {
      const res = await fetch(`${url}/__bench/seed`, {
        method: 'POST',
        headers: { 'x-bench-token': benchToken },
      });
      if (!res.ok) throw new Error(`seed failed: HTTP ${res.status}`);
      return (await res.json()) as { slug: string; token: string };
    };
    let id = 0;
    const call = async (s: { slug: string; token: string }, c: BenchCase): Promise<void> => {
      const res = await fetch(`${url}/w/${s.slug}/mcp`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${s.token}`,
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: ++id,
          method: 'tools/call',
          params: { name: c.tool, arguments: c.args },
        }),
      });
      const body = await res.text();
      if (!body.includes('"result"') || body.includes('"isError":true'))
        throw new Error(`${c.name ?? c.tool} did not succeed: ${body.slice(0, 300)}`);
    };
    const out: Record<string, number> = {};
    const warm = await seed();
    for (let i = 0; i < WARMUP; i++) for (const c of cases) await call(i % 2 === 0 ? warm : await seed(), c);
    for (const c of cases) {
      let cpu = 0;
      for (let done = 0; done < CALLS; done += PER_CREDENTIAL) {
        const s = await seed();
        await call(s, c); // the first call of a token records its use: left out
        const n = Math.min(PER_CREDENTIAL, CALLS - done);
        const before = workerdCpu(dev.pid as number);
        for (let i = 0; i < n; i++) await call(s, c);
        cpu += workerdCpu(dev.pid as number) - before;
      }
      out[c.name ?? c.tool] = Math.round((cpu / CALLS) * 10) / 10;
      process.stderr.write(`${(c.name ?? c.tool).padEnd(42)} ${out[c.name ?? c.tool]} ms\n`);
    }
    return out;
  } finally {
    stop();
    await new Promise((done) => setTimeout(done, 500));
    rmSync(dir, { recursive: true, force: true });
  }
}

// The Worker keeps shop names for ten minutes and cannot be moved past them: the report by name is measured warm.
const results = {
  ...(await session(
    false,
    benchCases().filter((c) => only.test(c.name ?? c.tool)),
  )),
  ...(await session(
    true,
    worstCases(Date.now()).filter((c) => only.test(c.name ?? c.tool)),
  )),
};
if (values.json !== undefined) writeFileSync(values.json, `${JSON.stringify(results, null, 2)}\n`);
