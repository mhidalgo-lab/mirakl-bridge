// SPDX-License-Identifier: Apache-2.0
// Which advisories on shipped dependencies are past the time limit of SECURITY.md. Run by the weekly run of
// security.yml, on main and on the latest release; never on a pull request, because it depends on the day it runs.
//   node scripts/check-advisories.ts [directory ...]
// The clock of an advisory starts when a fix is available: the advisory is published and so is the first patched
// version. Advisories under `audit.ignore` in this checkout's pnpm-workspace.yaml are left out.
import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ROOT } from './files.ts';

/** Days to release a fix, by severity (SECURITY.md). Low has none: it goes with the next regular update. */
export const LIMIT_DAYS: Readonly<Record<string, number | undefined>> = {
  critical: 7,
  high: 30,
  moderate: 90,
  medium: 90,
  low: undefined,
  info: undefined,
};
const DAY_MS = 86_400_000;

export interface Advisory {
  readonly github_advisory_id: string;
  readonly module_name: string;
  readonly severity: string;
  /** `>=1.2.3`, or null when no fix is published. */
  readonly patched_versions: string | null;
}

export interface Lookups {
  /** When the advisory was published (ISO 8601). */
  advisoryPublished(ghsa: string): Promise<string>;
  /** When that version of the package was published; undefined when the registry does not say. */
  versionPublished(name: string, version: string): Promise<string | undefined>;
}

export interface Finding {
  readonly id: string;
  readonly name: string;
  readonly severity: string;
  readonly state: 'overdue' | 'within limit' | 'no fix' | 'no limit';
  /** Whole days since a fix is available. */
  readonly days?: number;
  readonly limit?: number;
}

/** The lowest version of a `patched_versions` range; undefined when there is no fix. */
export function firstPatched(range: string | null): string | undefined {
  if (range === null) return undefined;
  return />=\s*(\d+\.\d+\.\d+[0-9A-Za-z.+-]*)/.exec(range)?.[1];
}

/** The ids under `audit.ignore` (or the deprecated `auditConfig.ignoreGhsas`) of a pnpm-workspace.yaml. */
export function ignoredIds(workspaceYaml: string): Set<string> {
  const ids = new Set<string>();
  let inside = false;
  for (const line of workspaceYaml.split('\n')) {
    if (/^\S/.test(line)) inside = /^audit(?:Config)?:/.test(line);
    const id = inside ? /^\s+-\s+['"]?(GHSA(?:-[0-9a-z]{4}){3})\b/.exec(line)?.[1] : undefined;
    if (id !== undefined) ids.add(id);
  }
  return ids;
}

export async function judge(advisory: Advisory, now: number, lookups: Lookups): Promise<Finding> {
  const { github_advisory_id: id, module_name: name, severity } = advisory;
  const base = { id, name, severity };
  const version = firstPatched(advisory.patched_versions);
  if (version === undefined) return { ...base, state: 'no fix' };
  // An unknown severity is held to the strictest limit rather than to none.
  const limit = severity in LIMIT_DAYS ? LIMIT_DAYS[severity] : LIMIT_DAYS['critical'];
  if (limit === undefined) return { ...base, state: 'no limit' };
  const published = Date.parse(await lookups.advisoryPublished(id));
  const fixed = Date.parse((await lookups.versionPublished(name, version)) ?? '');
  if (Number.isNaN(published)) throw new Error(`${id}: the advisory has no publication date`);
  const from = Number.isNaN(fixed) ? published : Math.max(published, fixed);
  const days = Math.floor((now - from) / DAY_MS);
  return { ...base, state: days > limit ? 'overdue' : 'within limit', days, limit };
}

/** The advisories of `pnpm audit --json`. Throws on anything else, so a failed audit never reads as "none". */
export function parseAudit(output: string): Advisory[] {
  const report = JSON.parse(output) as { advisories?: Record<string, Advisory> };
  if (report.advisories === undefined || report.advisories === null)
    throw new Error('pnpm audit did not answer with a list of advisories');
  return Object.values(report.advisories);
}

function audit(directory: string): Promise<string> {
  return new Promise((done, fail) => {
    execFile(
      'pnpm',
      ['audit', '--prod', '--json'],
      { cwd: directory, maxBuffer: 64 * 1024 * 1024 },
      // pnpm exits with 1 when it finds something: the report on stdout is what counts.
      (error, stdout) => (stdout.trim() === '' ? fail(error ?? new Error('empty report')) : done(stdout)),
    );
  });
}

async function getJson(url: string, headers: Record<string, string> = {}): Promise<Record<string, unknown>> {
  const response = await fetch(url, { headers: { 'user-agent': 'check-advisories', ...headers } });
  if (!response.ok) throw new Error(`${url} answered ${response.status}`);
  return (await response.json()) as Record<string, unknown>;
}

const online: Lookups = {
  async advisoryPublished(ghsa) {
    const token = process.env['GITHUB_TOKEN'];
    const body = await getJson(
      `https://api.github.com/advisories/${ghsa}`,
      token ? { authorization: `Bearer ${token}` } : {},
    );
    return String(body['published_at']);
  },
  async versionPublished(name, version) {
    const body = await getJson(`https://registry.npmjs.org/${name}`);
    return (body['time'] as Record<string, string> | undefined)?.[version];
  },
};

async function main(directories: readonly string[]): Promise<void> {
  const ignored = ignoredIds(readFileSync(join(ROOT, 'pnpm-workspace.yaml'), 'utf8'));
  let overdue = 0;
  for (const directory of directories) {
    const where = resolve(directory);
    const advisories = parseAudit(await audit(where)).filter((a) => !ignored.has(a.github_advisory_id));
    console.log(`${directory}: ${advisories.length} advisory(ies) on shipped dependencies`);
    for (const advisory of advisories) {
      const f = await judge(advisory, Date.now(), online);
      const age = f.days === undefined ? '' : `, fix available ${f.days} day(s), limit ${f.limit}`;
      console.log(`  ${f.state}: ${f.id} ${f.name} (${f.severity}${age})`);
      if (f.state === 'overdue') overdue++;
    }
  }
  if (overdue > 0) {
    console.error(`${overdue} advisory(ies) past the time limit of SECURITY.md.`);
    process.exitCode = 1;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const given = process.argv.slice(2);
  await main(given.length > 0 ? given : [ROOT]);
}
