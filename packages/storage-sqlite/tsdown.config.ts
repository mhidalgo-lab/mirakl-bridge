// SPDX-License-Identifier: Apache-2.0
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'tsdown';

export default defineConfig({
  entry: ['src/index.ts'],
  format: 'esm',
  platform: 'node',
  dts: true,
  clean: true,
  alias: {
    '@mirakl-bridge/storage': fileURLToPath(new URL('../storage/src/index.ts', import.meta.url)),
  },
  deps: { alwaysBundle: [/^@mirakl-bridge\//] },
});
