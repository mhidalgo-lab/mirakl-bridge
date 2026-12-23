// SPDX-License-Identifier: Apache-2.0
// pnpm docs:tools [--check] — writes docs/reference/tools.md from the tool definitions, so the reference cannot drift.
import { readFileSync, writeFileSync } from 'node:fs';
import { render } from './tool-render.ts';

const target = new URL('../docs/reference/tools.md', import.meta.url);

const content = render();
if (process.argv.includes('--check')) {
  let current = '';
  try {
    current = readFileSync(target, 'utf8');
  } catch {
    // missing counts as stale
  }
  if (current !== content) {
    console.error('docs/reference/tools.md is stale. Run: pnpm docs:tools');
    process.exitCode = 1;
  }
} else {
  writeFileSync(target, content);
  console.log('Wrote docs/reference/tools.md');
}
