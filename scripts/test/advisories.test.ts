// SPDX-License-Identifier: Apache-2.0
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  type Advisory,
  firstPatched,
  ignoredIds,
  judge,
  LIMIT_DAYS,
  type Lookups,
  parseAudit,
} from '../check-advisories.ts';
import { ROOT } from '../files.ts';

const NOW = Date.parse('2026-06-30T00:00:00Z');
const advisory = (severity: string, patched: string | null = '>=1.2.3'): Advisory => ({
  github_advisory_id: 'GHSA-aaaa-bbbb-cccc',
  module_name: 'example',
  severity,
  patched_versions: patched,
});
const lookups = (published: string, version?: string): Lookups => ({
  advisoryPublished: async () => published,
  versionPublished: async () => version,
});

describe('check-advisories', () => {
  it.each([
    ['critical', 7],
    ['high', 30],
    ['moderate', 90],
  ])('holds a %s advisory to %i days', async (severity, limit) => {
    const at = (days: number) => new Date(NOW - days * 86_400_000).toISOString();
    expect((await judge(advisory(severity), NOW, lookups(at(limit)))).state).toBe('within limit');
    expect((await judge(advisory(severity), NOW, lookups(at(limit + 1)))).state).toBe('overdue');
  });

  it('starts the clock when both the advisory and the fix are out', async () => {
    const late = await judge(advisory('critical'), NOW, lookups('2026-01-01', '2026-06-28T00:00:00Z'));
    expect(late).toMatchObject({ state: 'within limit', days: 2 });
    const early = await judge(advisory('critical'), NOW, lookups('2026-06-29T00:00:00Z', '2026-01-01'));
    expect(early).toMatchObject({ state: 'within limit', days: 1 });
  });

  it('gives no date to an advisory without a fix or without a limit', async () => {
    expect((await judge(advisory('critical', null), NOW, lookups('2020-01-01'))).state).toBe('no fix');
    expect((await judge(advisory('low'), NOW, lookups('2020-01-01'))).state).toBe('no limit');
  });

  it('holds an unknown severity to the strictest limit', async () => {
    expect((await judge(advisory('severe'), NOW, lookups('2026-06-01'))).limit).toBe(7);
  });

  it('reads the first patched version, the exceptions and only a real report', () => {
    expect(firstPatched('>=4.18.1')).toBe('4.18.1');
    expect(firstPatched('<0.0.0')).toBeUndefined();
    const yaml =
      'packages:\n  - a\naudit:\n  ignore:\n    # not reachable: we never parse it\n    - GHSA-aaaa-bbbb-cccc\n';
    expect([...ignoredIds(yaml)]).toEqual(['GHSA-aaaa-bbbb-cccc']);
    expect([...ignoredIds('other:\n  - GHSA-aaaa-bbbb-cccc\n')]).toEqual([]);
    expect(() => parseAudit('{"error":"offline"}')).toThrow();
    expect(parseAudit('{"advisories":{}}')).toEqual([]);
  });

  it('uses the limits SECURITY.md promises', () => {
    const policy = readFileSync(join(ROOT, 'SECURITY.md'), 'utf8');
    for (const [name, days] of [
      ['Critical', LIMIT_DAYS['critical']],
      ['High', LIMIT_DAYS['high']],
      ['Medium', LIMIT_DAYS['medium']],
    ])
      expect(policy).toContain(`| ${name} | ${days} days |`);
  });
});
