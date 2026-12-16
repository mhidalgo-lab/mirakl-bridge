// SPDX-License-Identifier: Apache-2.0
// Packages marked `"miraklBridge": { "runtime": "web" }` run on Node and on Workers (ADR-0004): their sources may
// not import `node:*` modules or use `process`, `Buffer` or `require`. Every package must declare its runtime
// (`web` or `node`), so a new package cannot skip the check by leaving it out.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ROOT } from './files.ts';

/** Checked on the raw text: the specifier is a string. */
export const SPECIFIER_CHECKS: Array<[RegExp, string]> = [
  [/\bfrom\s*['"]node:/, 'a node: import or re-export'],
  [/\bimport\s*['"]node:/, 'a bare node: import'],
  [/\bimport\s*\(\s*['"]node:/, 'a dynamic node: import'],
  [/\brequire\s*\(\s*['"]node:/, 'a node: require'],
];

/** Checked on code with comments and string contents removed, so prose and messages do not count. */
export const IDENTIFIER_CHECKS: Array<[RegExp, string]> = [
  [/(?<![.\w$])process\b(?!\s*:)|\bglobalThis\s*\.\s*process\b/, 'process'],
  [/(?<![.\w$])Buffer\b(?!\s*:)|\bglobalThis\s*\.\s*Buffer\b/, 'Buffer'],
  [/(?<![.\w$])require\s*\(/, 'require()'],
];

/** The code without comments and without the text of strings and templates (`${...}` expressions are kept). */
export function stripNoise(text: string): string {
  let out = '';
  let i = 0;
  const code = (stopAtBrace: boolean): void => {
    let depth = 0;
    while (i < text.length) {
      const c = text[i] as string;
      const n = text[i + 1];
      if (c === '/' && n === '/') {
        while (i < text.length && text[i] !== '\n') i++;
      } else if (c === '/' && n === '*') {
        const end = text.indexOf('*/', i + 2);
        i = end === -1 ? text.length : end + 2;
      } else if (c === "'" || c === '"') {
        i++;
        while (i < text.length && text[i] !== c && text[i] !== '\n') i += text[i] === '\\' ? 2 : 1;
        i++;
        out += '""';
      } else if (c === '`') {
        i++;
        while (i < text.length && text[i] !== '`') {
          if (text[i] === '\\') i += 2;
          else if (text[i] === '$' && text[i + 1] === '{') {
            i += 2;
            out += ' ';
            code(true);
          } else i++;
        }
        i++;
        out += '""';
      } else {
        if (stopAtBrace) {
          if (c === '{') depth++;
          if (c === '}') {
            if (depth === 0) {
              i++;
              return;
            }
            depth--;
          }
        }
        out += c;
        i++;
      }
    }
  };
  code(false);
  return out;
}

/** Problems of one source file of a web-runtime package. */
export function runtimeProblems(file: string, text: string): string[] {
  const problems: string[] = [];
  if (/\.[mc]ts$/.test(file)) problems.push('.mts/.cts files are not checked by the other rules; use .ts');
  for (const [re, what] of SPECIFIER_CHECKS) if (re.test(text)) problems.push(what);
  const code = stripNoise(text);
  for (const [re, what] of IDENTIFIER_CHECKS) if (re.test(code)) problems.push(what);
  return problems;
}

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.[mc]?tsx?$/.test(p) && !p.endsWith('.d.ts')) out.push(p);
  }
  return out;
}

function main(): number {
  let failures = 0;
  for (const pkg of readdirSync(join(ROOT, 'packages'))) {
    const manifest = JSON.parse(readFileSync(join(ROOT, 'packages', pkg, 'package.json'), 'utf8')) as {
      miraklBridge?: { runtime?: string };
    };
    const runtime = manifest.miraklBridge?.runtime;
    if (runtime !== 'web' && runtime !== 'node') {
      console.error(`packages/${pkg}/package.json: miraklBridge.runtime must be "web" or "node" (ADR-0004)`);
      failures++;
      continue;
    }
    if (runtime !== 'web') continue;
    for (const file of walk(join(ROOT, 'packages', pkg, 'src'))) {
      for (const what of runtimeProblems(file, readFileSync(file, 'utf8'))) {
        console.error(`${file.slice(ROOT.length)}: ${what} in a web-runtime package (ADR-0004)`);
        failures++;
      }
    }
  }
  return failures === 0 ? 0 : 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exitCode = main();
