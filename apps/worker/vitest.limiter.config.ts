// SPDX-License-Identifier: Apache-2.0
// The exact limiter on a Durable Object under workerd (P3-11). A separate project because the binding is off in the
// committed configuration: this one adds `LIMITER` (test/wrangler.limiter.jsonc) and runs only the limiter tests.
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { cloudflareTest } from '@cloudflare/vitest-plugin';
import { defineProject } from 'vitest/config';

const at = (path: string) => fileURLToPath(new URL(path, import.meta.url));
const src = (pkg: string) => at(`../../packages/${pkg}/src/index.ts`);

export default defineProject({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: at('./test/wrangler.limiter.jsonc') },
      miniflare: {
        bindings: {
          MB_MASTER_KEY: `v1:${randomBytes(32).toString('base64url')}`,
          MB_PUBLIC_URL: 'https://mcp.example.test',
          MB_PLAN: 'paid',
          MB_CONCURRENCY: '2',
        },
      },
    }),
  ],
  resolve: {
    alias: {
      '@mirakl-bridge/core': src('core'),
      '@mirakl-bridge/storage-d1': src('storage-d1'),
      '@mirakl-bridge/storage': src('storage'),
      '@mirakl-bridge/auth': src('auth'),
      '@mirakl-bridge/admin-ui': src('admin-ui'),
      '@mirakl-bridge/http-app': src('http-app'),
    },
  },
  test: {
    name: 'worker-limiter',
    dir: at('../..'),
    include: ['apps/worker/test-limiter/**/*.test.ts'],
    testTimeout: 60_000,
  },
});
