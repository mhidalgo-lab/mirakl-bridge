// SPDX-License-Identifier: Apache-2.0
// Keeps docs/security/evidence-map.md true to the tree: every threat of docs/THREAT_MODEL.md has one row, no row
// names a threat that does not exist, and every file, symbol and test name cited exists: a symbol as a whole word
// outside comments, a test as a title that is not skipped. It cannot tell whether a test would fail without its
// control: that is what review of a new row is for.
//   node scripts/check-evidence-map.ts
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './files.ts';

export const STATUSES = ['tested', 'tested in part', 'by design', 'accepted risk'] as const;

/** `path#symbol` in the control column; `path` followed by one or more quoted test names in the tests column. */
const CONTROL_RE = /`([^`#]+)#([^`]+)`/g;
const TEST_RE = /`([^`]+)`((?:\s*"(?:\\"|[^"])+",?)+)/g;
const NAME_RE = /"((?:\\"|[^"])+)"/g;
/** A backticked repository path, wherever it stands in the map. */
const PATH_RE = /`(\.?[\w.-]+(?:\/[\w.-]+)+\.\w+)(?:#[^`]*)?`/g;

export function threatIds(model: string): string[] {
  return [...model.matchAll(/^\| (T\d+) \|/gm)].map((m) => m[1] as string);
}

/** The source without its comments: whole-line and block comments, and those after code. */
export function withoutComments(path: string, source: string): string {
  if (/\.(?:[cm]?[jt]sx?)$/.test(path))
    return source
      .replace(/^[ \t]*\/\*[\s\S]*?\*\//gm, '')
      .replace(/^[ \t]*\/\/.*$/gm, '')
      .replace(/([;,{}()[\]])[ \t]*\/\/.*$/gm, '$1');
  return /(?:\.ya?ml|Dockerfile)$/.test(path) ? source.replace(/^[ \t]*#.*$/gm, '') : source;
}

const literal = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Whether `source` has `symbol` as a whole word: `rotate` is not found in `rotateCredentials`. */
export function hasSymbol(source: string, symbol: string): boolean {
  const before = /^\w/.test(symbol) ? '(?<![\\w$])' : '';
  const after = /\w$/.test(symbol) ? '(?![\\w$])' : '';
  return new RegExp(`${before}${literal(symbol)}${after}`).test(source);
}

/**
 * Whether `source` declares a test or a suite of exactly this title that runs: not with `.skip`, `.todo`, `xit` or
 * `xdescribe`, and not in a file that skips a whole suite.
 */
export function hasTitle(source: string, title: string): boolean {
  if (/\b(?:describe\.(?:skip|todo)|xdescribe)\b/.test(source)) return false;
  const titled = new RegExp(`\\(\\s*(['"\`])${literal(title)}\\1`, 'g');
  for (const match of source.matchAll(titled)) {
    const declared = source.slice(0, match.index).match(/\b(?:x?it|x?test|describe)\b(?:\.\w+)*/g);
    const call = declared?.at(-1) ?? '';
    if (!call.startsWith('x') && !/\.(?:skip|todo)\b/.test(call)) return true;
  }
  return false;
}

/** `markdown` without its HTML comments; one that never closes takes the text up to the next one with it. */
const withoutHtmlComments = (markdown: string): string =>
  markdown
    .split('<!--')
    .map((part, i) => (i === 0 ? part : part.split('-->').slice(1).join('-->')))
    .join('');

/** Problems of the map (empty: none). `read` gives a file of the repository, or undefined when there is none. */
export function findProblems(
  model: string,
  map: string,
  read: (path: string) => string | undefined,
): string[] {
  const problems: string[] = [];
  const code = (path: string): string | undefined => {
    const source = read(path);
    return source === undefined ? undefined : withoutComments(path, source);
  };
  // Commented-out threats and rows do not count.
  model = withoutHtmlComments(model);
  map = withoutHtmlComments(map);
  for (const path of new Set([...map.matchAll(PATH_RE)].map((m) => m[1] as string)))
    if (read(path) === undefined) problems.push(`no file ${path}`);
  const threats = threatIds(model);
  const seen = new Set<string>();
  for (const id of threats)
    if (threats.indexOf(id) !== threats.lastIndexOf(id)) problems.push(`${id}: twice in the threat model`);
  for (const line of map.split('\n')) {
    const row = /^\| (T\d+) \|/.exec(line);
    if (row === null) continue;
    const id = row[1] as string;
    if (seen.has(id)) problems.push(`${id}: more than one row`);
    seen.add(id);
    if (!threats.includes(id)) problems.push(`${id}: not a threat of the model`);
    // Cells are split on unescaped pipes.
    const cells = line.split(/(?<!\\)\|/).map((c) => c.trim());
    const [control = '', tests = '', status = ''] = cells.slice(2);
    if (!(STATUSES as readonly string[]).includes(status))
      problems.push(`${id}: status "${status}" is not one of ${STATUSES.join(', ')}`);
    const controls = [...control.matchAll(CONTROL_RE)];
    if (controls.length === 0) problems.push(`${id}: no control as \`path#symbol\``);
    for (const [, path = '', symbol = ''] of controls) {
      const source = code(path);
      if (source === undefined) problems.push(`${id}: no file ${path}`);
      else if (!hasSymbol(source, symbol)) problems.push(`${id}: "${symbol}" is not in ${path}`);
    }
    let named = 0;
    for (const [, path = '', names = ''] of tests.matchAll(TEST_RE)) {
      const source = code(path);
      for (const [, name = ''] of names.matchAll(NAME_RE)) {
        named++;
        const title = name.replace(/\\"/g, '"').replace(/\\\|/g, '|');
        if (source !== undefined && !hasTitle(source, title))
          problems.push(`${id}: no test "${title}" in ${path}`);
      }
    }
    if (named === 0 && status.startsWith('tested')) problems.push(`${id}: "${status}" without a test`);
  }
  for (const id of threats) if (!seen.has(id)) problems.push(`${id}: no row in the evidence map`);
  return problems;
}

function main(): number {
  const read = (path: string): string | undefined => {
    const full = join(ROOT, path);
    return existsSync(full) ? readFileSync(full, 'utf8') : undefined;
  };
  const problems = findProblems(
    read('docs/THREAT_MODEL.md') ?? '',
    read('docs/security/evidence-map.md') ?? '',
    read,
  );
  for (const p of problems) console.error(`check-evidence-map: ${p}`);
  if (problems.length > 0) return 1;
  console.log(`check-evidence-map: ${threatIds(read('docs/THREAT_MODEL.md') ?? '').length} threats mapped.`);
  return 0;
}

if (import.meta.main) process.exitCode = main();
