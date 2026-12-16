// SPDX-License-Identifier: Apache-2.0
// The CI bench (P3-09) on Node, kept out of `pnpm test`: run it with `pnpm bench:worker`.
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const src = (pkg: string) => fileURLToPath(new URL(`../../../packages/${pkg}/src/index.ts`, import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      '@mirakl-bridge/core': src('core'),
      '@mirakl-bridge/storage-sqlite': src('storage-sqlite'),
      '@mirakl-bridge/storage': src('storage'),
      '@mirakl-bridge/auth': src('auth'),
      '@mirakl-bridge/admin-ui': src('admin-ui'),
    },
  },
  test: {
    root: fileURLToPath(new URL('.', import.meta.url)),
    include: ['bench.test.ts', 'profile.test.ts'],
    testTimeout: 300_000,
  },
});
