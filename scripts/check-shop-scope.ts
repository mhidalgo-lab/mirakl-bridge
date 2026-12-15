// SPDX-License-Identifier: Apache-2.0
// Every core tool has a shop-scope mode and a reason in the "Shop scope" table of docs/dev/tool-conventions.md, and the
// table names no tool that does not exist (ADR-0018).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { CORE_TOOLS, SHOP_SCOPES } from '../packages/core/src/index.ts';
import { ROOT } from './files.ts';

const doc = readFileSync(join(ROOT, 'docs/dev/tool-conventions.md'), 'utf8');
const start = doc.indexOf('## Shop scope');
const end = doc.indexOf('## Composite tools');
const section = start < 0 || end < start ? '' : doc.slice(start, end);
const rows = new Map<string, string[]>();
for (const line of section.split('\n')) {
  const m = /^\| `([a-z_]+)` \|/.exec(line);
  if (m?.[1] !== undefined && !(SHOP_SCOPES as readonly string[]).includes(m[1]))
    rows.set(
      m[1],
      line.split('|').map((c) => c.trim()),
    );
}

const problems: string[] = [];
if (section === '')
  problems.push('docs/dev/tool-conventions.md has no "Shop scope" section before "Composite tools"');
for (const t of CORE_TOOLS) {
  if (!(SHOP_SCOPES as readonly string[]).includes(t.shopScope))
    problems.push(`${t.name}: no valid shopScope`);
  const cells = rows.get(t.name);
  if (cells === undefined) problems.push(`${t.name}: missing from the Shop scope table`);
  else {
    if (cells[2] !== t.shopScope)
      problems.push(`${t.name}: table says "${cells[2]}", the tool says "${t.shopScope}"`);
    if ((cells[3] ?? '').length < 10) problems.push(`${t.name}: the table needs a reason`);
  }
}
const known = new Set(CORE_TOOLS.map((t) => t.name));
for (const name of rows.keys())
  if (!known.has(name)) problems.push(`${name}: in the Shop scope table but not a core tool`);

if (problems.length > 0) {
  console.error(
    `check-shop-scope: ${problems.length} problem(s)\n${problems.map((p) => `  ${p}`).join('\n')}`,
  );
  process.exit(1);
}
console.log(`check-shop-scope: ${CORE_TOOLS.length} tools, every shop scope documented.`);
