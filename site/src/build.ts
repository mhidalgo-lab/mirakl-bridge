// SPDX-License-Identifier: Apache-2.0
// pnpm site:build: the CLI (for its help), the content, VitePress, then the policy on every page.
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { build } from 'vitepress';
import { buildCli, stage } from './content.ts';
import { withPolicy } from './csp.ts';
import { DIST, SITE } from './paths.ts';

buildCli();
const { version } = stage();
await build(SITE);
for (const file of readdirSync(DIST, { recursive: true, encoding: 'utf8' })) {
  if (!file.endsWith('.html')) continue;
  const path = join(DIST, file);
  writeFileSync(path, withPolicy(readFileSync(path, 'utf8')));
}
console.log(`site: built for ${version} into ${DIST}`);
