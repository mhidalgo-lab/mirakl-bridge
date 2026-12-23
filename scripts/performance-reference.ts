// SPDX-License-Identifier: Apache-2.0
// Writes the measured tables of docs/reference/performance.md from the bench output, between its markers:
//   BENCH_JSON=bench.json pnpm bench:worker
//   node apps/worker/bench/workerd.ts --json after-1.json        (repeat; alternate with the version to compare)
//   node scripts/performance-reference.ts --bench bench.json --cpu full-1.json,full-2.json
// and, to compare two versions, --before <files> --after <files> from alternating runs.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { cpus, totalmem } from 'node:os';
import { parseArgs } from 'node:util';
import { CORE_TOOLS } from '../packages/core/src/index.ts';

const target = new URL('../docs/reference/performance.md', import.meta.url);

interface Measured {
  readonly tool: string;
  readonly upstream: number;
  readonly dbCalls: number;
  readonly depth: number;
  readonly depthOneByOne: number;
}

const { values } = parseArgs({
  options: {
    bench: { type: 'string' },
    cpu: { type: 'string' },
    before: { type: 'string' },
    after: { type: 'string' },
  },
});
if (values.bench === undefined || values.cpu === undefined) {
  console.error(
    'usage: node scripts/performance-reference.ts --bench <file> --cpu <files> [--before <files> --after <files>]',
  );
  process.exit(2);
}
const json = <T>(file: string): T => JSON.parse(readFileSync(file, 'utf8')) as T;
const bench = json<Record<string, Measured>>(values.bench);
const runs = (files: string | undefined): Array<Record<string, number>> =>
  files === undefined ? [] : files.split(',').map((f) => json<Record<string, number>>(f));
const cpuRuns = runs(values.cpu);
const after = runs(values.after);
const before = runs(values.before);

const num = (n: number): string => String(Math.round(n * 10) / 10);
/** Median of the runs and, with more than one, their lowest and highest. */
function spread(all: Array<Record<string, number>>, name: string): string {
  const xs = all.flatMap((r) => (r[name] === undefined ? [] : [r[name]])).sort((a, b) => a - b);
  if (xs.length === 0) return 'not measured';
  const mid = Math.floor(xs.length / 2);
  const median =
    xs.length % 2 === 1 ? (xs[mid] as number) : ((xs[mid - 1] as number) + (xs[mid] as number)) / 2;
  return xs.length === 1
    ? num(median)
    : `${num(median)} (${num(xs[0] as number)}-${num(xs.at(-1) as number)})`;
}

/** The worst cases of one tool, by the label the bench gave them. */
const worstOf = (tool: string): string[] => Object.keys(bench).filter((n) => n.startsWith(`${tool} (worst`));

const rows: string[] = [];
for (const t of CORE_TOOLS) {
  const typical = bench[t.name];
  const worst = worstOf(t.name);
  if (typical === undefined) {
    rows.push(`| \`${t.name}\` | ${t.cost} | not measured | | | |`);
    continue;
  }
  for (const [i, name] of (worst.length === 0 ? [undefined] : worst).entries()) {
    const w = name === undefined ? undefined : (bench[name] as Measured);
    const label = name?.includes(', ') === true ? ` (worst ${name.slice(name.indexOf(', ') + 2, -1)})` : '';
    const both = (a: string, b: string | undefined): string => (b === undefined ? a : `${a} / ${b}`);
    rows.push(
      `| \`${t.name}\`${label} | ${t.cost} | ${both(i === 0 ? num(typical.upstream) : '-', w && num(w.upstream))} | ${both(
        i === 0 ? `${typical.depthOneByOne} -> ${typical.depth}` : '-',
        w && `${w.depthOneByOne} -> ${w.depth}`,
      )} | ${both(i === 0 ? num(typical.dbCalls) : '-', w && num(w.dbCalls))} | ${both(
        i === 0 ? spread(cpuRuns, t.name) : '-',
        name === undefined ? undefined : spread(cpuRuns, name),
      )} |`,
    );
  }
}

const compared = Object.keys(bench).filter((name) => name.startsWith('report_') || name.includes('(worst'));
const cpu = cpus();
const git = (...args: string[]): string => execFileSync('git', args, { encoding: 'utf8' }).trim();
const version = json<{ version: string }>(
  new URL('../apps/cli/package.json', import.meta.url).pathname,
).version;

const generated = [
  `Measured ${new Date().toISOString().slice(0, 10)}, version ${version} at commit ${git('rev-parse', '--short', 'HEAD')}, Node ${process.versions.node}, ${cpu.length} x ${cpu[0]?.model.trim()}, ${Math.round(totalmem() / 2 ** 30)} GiB, ${process.platform}. CPU: ${cpuRuns.length} run(s) of \`bench/workerd.ts\` over every case (median, lowest-highest).`,
  '',
  '| Tool | Declared cost | Requests, typical / worst | Chain, one by one -> now | D1 queries | workerd CPU ms |',
  '|---|---|---|---|---|---|',
  ...rows,
  ...(before.length === 0
    ? []
    : [
        '',
        `CPU before and after sending reads side by side, the same machine, ${before.length} and ${after.length} alternating runs (median, lowest-highest):`,
        '',
        '| Case | before, ms | after, ms |',
        '|---|---|---|',
        ...compared.map((name) => `| ${name} | ${spread(before, name)} | ${spread(after, name)} |`),
      ]),
].join('\n');

const [head, rest] = readFileSync(target, 'utf8').split('<!-- measured:start -->');
const tail = rest?.split('<!-- measured:end -->')[1];
if (head === undefined || tail === undefined) throw new Error('performance.md has lost its markers');
writeFileSync(target, `${head}<!-- measured:start -->\n\n${generated}\n\n<!-- measured:end -->${tail}`);
