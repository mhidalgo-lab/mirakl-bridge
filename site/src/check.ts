// SPDX-License-Identifier: Apache-2.0
// pnpm site:check, after pnpm site:build. External links are not here: they fail for reasons that are not ours
// (src/external.ts reports them).
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { browserChecks } from './browser.ts';
import { brokenLinks, readPages } from './links.ts';
import { DIST } from './paths.ts';
import { serve } from './serve.ts';

if (!existsSync(join(DIST, 'index.html'))) throw new Error('No built site: run pnpm site:build first.');
const pages = readPages();
const failures = brokenLinks(pages).map((f) => `link: ${f}`);
console.log(`links: ${pages.length} pages, ${failures.length} broken`);
const server = await serve();
try {
  const browser = await browserChecks(server.url);
  for (const line of browser.report) console.log(`budget: ${line}`);
  failures.push(...browser.failures);
} finally {
  server.close();
}
for (const failure of failures) console.error(failure);
console.log(failures.length === 0 ? 'site: all checks passed' : `site: ${failures.length} failures`);
process.exitCode = failures.length === 0 ? 0 : 1;
