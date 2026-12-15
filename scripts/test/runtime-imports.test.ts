// SPDX-License-Identifier: Apache-2.0
// The web-runtime check (ADR-0004) catches every spelling of a Node-only dependency, and ignores prose.
import { describe, expect, it } from 'vitest';
import { runtimeProblems } from '../check-runtime-imports.ts';

const bad = (code: string, file = 'x.ts'): string[] => runtimeProblems(file, code);

describe('check-runtime-imports', () => {
  it('catches node: imports in every form', () => {
    for (const code of [
      "import { x } from 'node:fs';",
      "import 'node:fs';",
      "export * from 'node:path';",
      "export { a } from 'node:path';",
      "const m = await import('node:fs');",
      "const m = require('node:fs');",
      'import {x} from"node:fs"',
    ])
      expect(bad(code).length, code).toBeGreaterThan(0);
  });
  it('catches process and Buffer however they are used', () => {
    for (const code of [
      'const a = process.env.X;',
      'const p = process;',
      'f(process)',
      'const x = globalThis.process;',
      'const b = Buffer.from("a");',
      'const B = Buffer;',
      'new Buffer(2)',
      'const r = require("x");',
      // biome-ignore lint/suspicious/noTemplateCurlyInString: source text under test
      'const s = `${process.cwd()}`;',
    ])
      expect(bad(code).length, code).toBeGreaterThan(0);
  });
  it('catches .mts and .cts files', () => {
    expect(bad('export const a = 1;', 'src/a.mts').length).toBeGreaterThan(0);
    expect(bad('export const a = 1;', 'src/a.cts').length).toBeGreaterThan(0);
    expect(bad('export const a = 1;', 'src/a.ts')).toEqual([]);
  });
  it('ignores prose in comments and strings, and property names', () => {
    for (const code of [
      '// the process ends; Buffer is not used\nexport const a = 1;',
      '/* process Buffer */ export const a = 1;',
      'export const m = "the process failed, see Buffer";',
      // biome-ignore lint/suspicious/noTemplateCurlyInString: source text under test
      'export const t = `a process ${1} buffer`;',
      'export const o = { process: 1, Buffer: 2 }; o.process; ',
    ])
      expect(bad(code), code).toEqual([]);
  });
});
