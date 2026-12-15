// SPDX-License-Identifier: Apache-2.0
// Bundles the Worker's real entry for the auxiliary isolates of the cross-isolate tests (P3-04). The result is
// git-ignored (`.wrangler/`).
import { join } from 'node:path';
import { buildSync } from 'esbuild';

/** Bundles `src/index.ts` of the Worker at `root` and returns the file's path. */
export function buildWorkerBundle(root: string): string {
  const outfile = join(root, '.wrangler', 'test-bundle', 'index.js');
  buildSync({
    entryPoints: [join(root, 'src', 'index.ts')],
    bundle: true,
    format: 'esm',
    platform: 'neutral',
    target: 'es2023',
    conditions: ['source', 'workerd', 'worker', 'browser'],
    mainFields: ['module', 'main'],
    external: ['cloudflare:*', 'node:*'],
    outfile,
    logLevel: 'error',
  });
  return outfile;
}
