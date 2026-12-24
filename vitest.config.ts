// SPDX-License-Identifier: Apache-2.0
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    projects: ['packages/*', 'apps/*', 'apps/worker/vitest.limiter.config.ts', 'scripts', 'site'],
  },
});
