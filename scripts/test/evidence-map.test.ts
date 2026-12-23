// SPDX-License-Identifier: Apache-2.0
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { findProblems, hasTitle, threatIds } from '../check-evidence-map.ts';
import { ROOT } from '../files.ts';

const MODEL = '| Id | Threat |\n|---|---|\n| T1 | a |\n| T2 | b |\n';
const FILES: Record<string, string> = {
  'src/a.ts': 'export function guard() {}',
  'test/a.test.ts': "it('refuses it', () => {});\nit.each(x)(\n  '%s is refused',\n  f);",
};
const read = (path: string) => FILES[path];
const row = (
  id: string,
  control = '`src/a.ts#guard`',
  tests = '`test/a.test.ts` "refuses it"',
  status = 'tested',
) => `| ${id} | ${control} | ${tests} | ${status} | |`;
const problems = (...rows: string[]) => findProblems(MODEL, rows.join('\n'), read);

describe('check-evidence-map', () => {
  it('accepts a complete map', () => {
    expect(problems(row('T1'), row('T2', undefined, '`test/a.test.ts` "%s is refused"'))).toEqual([]);
    expect(problems(row('T1'), row('T2', undefined, '', 'by design'))).toEqual([]);
  });

  it('refuses a threat without a row, a row without a threat and two rows for one', () => {
    expect(problems(row('T1'))).toEqual(['T2: no row in the evidence map']);
    expect(problems(row('T1'), row('T2'), row('T3'))).toEqual(['T3: not a threat of the model']);
    expect(problems(row('T1'), row('T1'), row('T2'))).toEqual(['T1: more than one row']);
  });

  it('refuses a file, symbol or test name that does not exist', () => {
    const bad = [
      row('T1', '`src/gone.ts#guard`'),
      row('T2', '`src/a.ts#gone`', '`test/a.test.ts` "refuses it", "refuses that"'),
    ];
    expect(problems(...bad)).toEqual([
      'T1: no file src/gone.ts',
      'T2: "gone" is not in src/a.ts',
      'T2: no test "refuses that" in test/a.test.ts',
    ]);
    expect(problems(row('T1'), row('T2', undefined, '`test/gone.test.ts` "x"'))).toEqual([
      'T2: no file test/gone.test.ts',
    ]);
  });

  it('refuses "tested" without a test and an unknown status', () => {
    expect(problems(row('T1', undefined, ''), row('T2', undefined, undefined, 'fine'))).toEqual([
      'T1: "tested" without a test',
      expect.stringContaining('T2: status "fine"'),
    ]);
  });

  it('matches whole titles only', () => {
    expect(hasTitle("it('refuses it now', f)", 'refuses it')).toBe(false);
    expect(hasTitle("const a = 'refuses it'", 'refuses it')).toBe(false);
  });

  it('holds for this repository', () => {
    const file = (path: string) => {
      try {
        return readFileSync(join(ROOT, path), 'utf8');
      } catch {
        return undefined;
      }
    };
    const model = file('docs/THREAT_MODEL.md') ?? '';
    expect(threatIds(model).length).toBeGreaterThanOrEqual(78);
    expect(findProblems(model, file('docs/security/evidence-map.md') ?? '', file)).toEqual([]);
  });
});
