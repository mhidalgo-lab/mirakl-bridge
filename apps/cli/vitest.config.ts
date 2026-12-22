// SPDX-License-Identifier: Apache-2.0
import { fileURLToPath } from 'node:url';
import { defineProject } from 'vitest/config';

export default defineProject({
  resolve: {
    alias: {
      '@mirakl-bridge/core': fileURLToPath(new URL('../../packages/core/src/index.ts', import.meta.url)),
      '@mirakl-bridge/storage': fileURLToPath(
        new URL('../../packages/storage/src/index.ts', import.meta.url),
      ),
      '@mirakl-bridge/storage-sqlite': fileURLToPath(
        new URL('../../packages/storage-sqlite/src/index.ts', import.meta.url),
      ),
      '@mirakl-bridge/auth': fileURLToPath(new URL('../../packages/auth/src/index.ts', import.meta.url)),
      // Before the package itself: an alias also matches the paths under its name.
      '@mirakl-bridge/admin-ui/snippets': fileURLToPath(
        new URL('../../packages/admin-ui/src/snippets.ts', import.meta.url),
      ),
      '@mirakl-bridge/admin-ui': fileURLToPath(
        new URL('../../packages/admin-ui/src/index.ts', import.meta.url),
      ),
      '@mirakl-bridge/http-app': fileURLToPath(
        new URL('../../packages/http-app/src/index.ts', import.meta.url),
      ),
    },
  },
  test: { name: 'cli', testTimeout: 30_000 },
});
