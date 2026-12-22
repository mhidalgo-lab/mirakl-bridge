// SPDX-License-Identifier: Apache-2.0
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'tsdown';

export default defineConfig({
  entry: ['src/index.ts'],
  format: 'esm',
  platform: 'node',
  dts: false,
  clean: true,
  // The workspace packages are private: bundle them from their sources. Third-party packages stay dependencies.
  alias: {
    '@mirakl-bridge/core': fileURLToPath(new URL('../../packages/core/src/index.ts', import.meta.url)),
    '@mirakl-bridge/storage': fileURLToPath(new URL('../../packages/storage/src/index.ts', import.meta.url)),
    '@mirakl-bridge/storage-sqlite': fileURLToPath(
      new URL('../../packages/storage-sqlite/src/index.ts', import.meta.url),
    ),
    '@mirakl-bridge/auth': fileURLToPath(new URL('../../packages/auth/src/index.ts', import.meta.url)),
    // Before the package itself: the client snippets alone, without the panel's JSX.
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
  deps: { alwaysBundle: [/^@mirakl-bridge\//] },
  outputOptions: { inlineDynamicImports: true },
});
