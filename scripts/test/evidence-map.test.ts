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
      'no file src/gone.ts',
      'T1: no file src/gone.ts',
      'T2: "gone" is not in src/a.ts',
      'T2: no test "refuses that" in test/a.test.ts',
    ]);
    expect(problems(row('T1'), row('T2', undefined, '`test/gone.test.ts` "x"'))).toEqual([
      'no file test/gone.test.ts',
    ]);
  });

  it('refuses "tested" without a test and an unknown status', () => {
    expect(problems(row('T1', undefined, ''), row('T2', undefined, undefined, 'fine'))).toEqual([
      'T1: "tested" without a test',
      expect.stringContaining('T2: status "fine"'),
    ]);
  });

  it('checks a cited path that has no test name', () => {
    expect(problems(row('T1'), row('T2', undefined, '`test/gone.test.ts`', 'by design'))).toEqual([
      'no file test/gone.test.ts',
    ]);
  });

  it('does not take a symbol or a test from a comment, from a longer word or from a skipped test', () => {
    const files: Record<string, string> = {
      'src/a.ts': '// guard\n/** guard */\nconst guardian = 1; // guard\n',
      'test/a.test.ts': "it.skip('refuses it', f);\n// it('refuses that', f);",
    };
    const found = findProblems(
      MODEL,
      [row('T1', undefined, '`test/a.test.ts` "refuses it", "refuses that"'), row('T2')].join('\n'),
      (path) => files[path],
    );
    expect(found).toContain('T1: "guard" is not in src/a.ts');
    expect(found).toContain('T1: no test "refuses it" in test/a.test.ts');
    expect(found).toContain('T1: no test "refuses that" in test/a.test.ts');
    for (const skipped of [
      "xit('t', f)",
      "it.todo('t')",
      "it.skip.each(x)(\n 't', f)",
      "describe.skip('s', () => {\n it('t', f) })",
    ])
      expect(hasTitle(skipped, 't'), skipped).toBe(false);
    expect(hasTitle("it.skipIf(windows)('t', f)", 't')).toBe(true);
  });

  it('ignores commented-out rows', () => {
    expect(problems(row('T1'), `<!--\n${row('T2')}\n-->`)).toEqual(['T2: no row in the evidence map']);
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
