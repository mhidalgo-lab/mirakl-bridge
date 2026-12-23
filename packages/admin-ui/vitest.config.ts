// SPDX-License-Identifier: Apache-2.0
import { fileURLToPath } from 'node:url';
import { defineProject } from 'vitest/config';

export default defineProject({
  resolve: {
    alias: {
      '@mirakl-bridge/core': fileURLToPath(new URL('../core/src/index.ts', import.meta.url)),
    },
  },
  test: { name: 'admin-ui' },
});
