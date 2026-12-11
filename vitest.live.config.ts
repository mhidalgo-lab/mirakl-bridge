// SPDX-License-Identifier: Apache-2.0
// The live suite against a Mirakl test instance. Never part of `pnpm test`; never on fork PRs.
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const src = (pkg: string) => fileURLToPath(new URL(`./packages/${pkg}/src/index.ts`, import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      '@mirakl-bridge/core': src('core'),
    },
  },
  test: {
    include: ['live/**/*.live.test.ts'],
    testTimeout: 60_000,
    // One request at a time against an instance we may not own.
    fileParallelism: false,
  },
});
