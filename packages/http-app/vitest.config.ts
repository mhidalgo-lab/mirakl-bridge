// SPDX-License-Identifier: Apache-2.0
import { fileURLToPath } from 'node:url';
import { defineProject } from 'vitest/config';

const src = (pkg: string) => fileURLToPath(new URL(`../${pkg}/src/index.ts`, import.meta.url));

export default defineProject({
  resolve: {
    alias: {
      '@mirakl-bridge/core': src('core'),
      '@mirakl-bridge/storage': src('storage'),
      '@mirakl-bridge/auth': src('auth'),
      '@mirakl-bridge/admin-ui': src('admin-ui'),
      '@mirakl-bridge/storage-sqlite': src('storage-sqlite'),
    },
  },
  test: { name: 'http-app', testTimeout: 30_000 },
});
