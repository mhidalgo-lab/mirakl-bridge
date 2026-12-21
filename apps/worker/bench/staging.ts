// SPDX-License-Identifier: Apache-2.0
// MB_BENCH_TOKEN=<seed secret> node apps/worker/bench/staging.ts --config <wrangler config> --url <worker url> [--rounds N]
// Drives the staging bench Worker (bench/entry.ts) and reads CPU time per invocation from `wrangler tail`. Each request
// is tagged with `?bench=<tool>.<round>` so its tail event can be matched. Prints a JSON report on stdout: cold-start
// CPU and, per tool, p50/p95/max CPU and wall time. Needs `wrangler login`; never prints the bench token.
import { spawn } from 'node:child_process';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { benchCases } from './cases.ts';

const { values } = parseArgs({
  options: {
    config: { type: 'string' },
    url: { type: 'string' },
    rounds: { type: 'string', default: '10' },
  },
});
// The seed secret comes from the environment, never from a file or the command line (process lists show arguments).
const benchToken = process.env['MB_BENCH_TOKEN']?.trim() ?? '';
if (values.config === undefined || values.url === undefined || benchToken === '') {
  console.error(
    'usage: MB_BENCH_TOKEN=<secret> node apps/worker/bench/staging.ts --config <file> --url <url> [--rounds N]',
  );
  process.exit(2);
}
const base = values.url.replace(/\/$/, '');
const rounds = Number(values.rounds);

interface TailEvent {
  cpuTime?: number;
  wallTime?: number;
  outcome?: string;
  event?: { request?: { url?: string } };
}

// The tail runs from apps/worker: an absolute config path, so a path relative to the caller still resolves.
const tail = spawn('npx', ['wrangler', 'tail', '--config', resolve(values.config), '--format', 'json'], {
  cwd: new URL('..', import.meta.url),
  shell: process.platform === 'win32',
  // Its own process group on POSIX, so stopping it also stops the wrangler process npx starts.
  detached: process.platform !== 'win32',
  env: { ...process.env, WRANGLER_HIDE_BANNER: 'true' },
});
// npx leaves wrangler running when only npx is stopped: stop the whole group (POSIX) or tree (Windows).
const stopTail = (): void => {
  if (tail.pid === undefined) return;
  try {
    if (process.platform === 'win32') spawn('taskkill', ['/pid', String(tail.pid), '/T', '/F']);
    else process.kill(-tail.pid, 'SIGTERM');
  } catch {
    // already gone
  }
};
process.on('exit', stopTail); // also on an error below
for (const signal of ['SIGINT', 'SIGTERM'] as const)
  process.on(signal, () => {
    stopTail();
    process.exit(130);
  });

let raw = '';
tail.stdout.on('data', (d: Buffer) => {
  raw += d.toString();
});
tail.stderr.on('data', (d: Buffer) => process.stderr.write(d));
let tailExited = false;
tail.on('exit', (code) => {
  tailExited = true;
  if (code !== null && code !== 0) process.stderr.write(`wrangler tail exited with code ${code}\n`);
});
await new Promise((done) => setTimeout(done, 12_000)); // tail needs a moment to attach
if (tailExited) throw new Error('wrangler tail stopped before the bench began; see its output above');

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
const tag = (t: string) => `bench=${encodeURIComponent(t)}`;

// Cold start: the first request a fresh deployment's isolate serves (boot, migrate, app).
const cold = await fetch(`${base}/healthz?${tag('cold')}`);
await cold.text();

const seeded = await fetch(`${base}/__bench/seed`, {
  method: 'POST',
  headers: { 'x-bench-token': benchToken },
});
if (!seeded.ok) throw new Error(`seed failed: HTTP ${seeded.status}`);
const { slug, token } = (await seeded.json()) as { slug: string; token: string };

let id = 0;
const call = async (label: string, tool: string, args: unknown): Promise<string> => {
  const res = await fetch(`${base}/w/${slug}/mcp?${tag(label)}`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: ++id,
      method: 'tools/call',
      params: { name: tool, arguments: args },
    }),
  });
  return res.text();
};

const cases = benchCases();
for (const c of cases) await call(`warm-${c.tool}`, c.tool, c.args);
for (let r = 0; r < rounds; r++)
  for (const c of cases) {
    const body = await call(`${c.tool}.${r}`, c.tool, c.args);
    if (body.includes('"isError":true') && r === 0) console.error(`warning: ${c.tool} returned a tool error`);
    await sleep(1_100 / cases.length); // stay under the per-operation pacing of the shared gate
  }

await sleep(10_000);
stopTail();

const events: TailEvent[] = raw
  .split(/^}$/m)
  .map((chunk) => chunk.trim())
  .filter((chunk) => chunk.startsWith('{'))
  .map((chunk) => JSON.parse(`${chunk}}`) as TailEvent);

if (events.length === 0) throw new Error('wrangler tail captured no events: nothing to report');

const byLabel = new Map<string, TailEvent>();
for (const e of events) {
  const url = e.event?.request?.url;
  if (url === undefined) continue;
  const label = new URL(url).searchParams.get('bench');
  if (label !== null) byLabel.set(label, e);
}

const stats = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const at = (p: number) => s[Math.min(s.length - 1, Math.floor(p * s.length))] ?? 0;
  return { n: s.length, p50: at(0.5), p95: at(0.95), max: s[s.length - 1] ?? 0 };
};

const tools: Record<string, unknown> = {};
for (const c of cases) {
  const evs = Array.from({ length: rounds }, (_, r) => byLabel.get(`${c.tool}.${r}`)).filter(
    (e): e is TailEvent => e !== undefined,
  );
  tools[c.tool] = {
    cpuMs: stats(evs.map((e) => e.cpuTime ?? 0)),
    wallMs: stats(evs.map((e) => e.wallTime ?? 0)),
    outcomes: [...new Set(evs.map((e) => e.outcome))],
  };
}
const coldEvent = byLabel.get('cold');
process.stdout.write(
  `${JSON.stringify(
    {
      at: new Date().toISOString(),
      rounds,
      events: events.length,
      coldStart: coldEvent ? { cpuMs: coldEvent.cpuTime, wallMs: coldEvent.wallTime } : 'not captured',
      tools,
    },
    null,
    2,
  )}\n`,
);
