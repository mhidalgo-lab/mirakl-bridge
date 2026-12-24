// SPDX-License-Identifier: Apache-2.0
// pnpm site:build: the CLI (for its help), the content, Astro, the addresses of the sections, then the policy on every
// page.
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { buildCli, stage } from './content.ts';
import { withPolicy } from './csp.ts';
import { DIST, SITE } from './paths.ts';
import { nameSearchButton } from './theme-fixes.ts';

// Before Astro is loaded: it reads this once.
process.env['ASTRO_TELEMETRY_DISABLED'] = '1';
buildCli();
const { version } = stage();
// Nothing from an earlier build, whose pages may be gone.
rmSync(join(SITE, '.build', 'cache'), { recursive: true, force: true });
const { build } = await import('astro');
await build({ root: SITE });
const files = () =>
  readdirSync(DIST, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.html'));
// A section's index is written as `guide.html`; `guide/` needs a file of its own, the address it always had.
for (const file of files()) {
  const folder = join(DIST, file.slice(0, -'.html'.length));
  if (!existsSync(folder)) continue;
  mkdirSync(folder, { recursive: true });
  copyFileSync(join(DIST, file), join(folder, 'index.html'));
}
for (const file of files()) {
  const path = join(DIST, file);
  writeFileSync(path, withPolicy(nameSearchButton(readFileSync(path, 'utf8'))));
}
console.log(`site: built for ${version} into ${DIST}`);
