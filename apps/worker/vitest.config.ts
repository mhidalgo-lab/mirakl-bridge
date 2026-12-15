// SPDX-License-Identifier: Apache-2.0
// Tests under workerd (P3-06): the Worker's own tests, the storage contract suite on D1, and the Phase 2 HTTP suites
// (isolation, auth, limits, pass-through, admin…) running unchanged on D1. They build their app through
// `openSqliteStorage(':memory:')`, which this project aliases to a D1 shim that starts every harness on an empty
// database (test/d1-shim.ts).
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { cloudflareTest } from '@cloudflare/vitest-plugin';
import { defineProject } from 'vitest/config';

const at = (path: string) => fileURLToPath(new URL(path, import.meta.url));
const src = (pkg: string) => at(`../../packages/${pkg}/src/index.ts`);

/** A throwaway master key for this test run only. */
const TEST_MASTER_KEY = `v1:${randomBytes(32).toString('base64url')}`;

/** Phase 2 suites that run on the Worker too. Each must pass on D1 exactly as on SQLite. */
export const SHARED_SUITES = [
  'packages/http-app/test/isolation.test.ts',
  'packages/http-app/test/auth.test.ts',
  'packages/http-app/test/access.test.ts',
  'packages/http-app/test/limits.test.ts',
  'packages/http-app/test/passthrough.test.ts',
  'packages/http-app/test/mcp.test.ts',
  'packages/http-app/test/security.test.ts',
  'packages/http-app/test/audit.test.ts',
  'packages/http-app/test/admin.test.ts',
  'packages/http-app/test/admin-hardening.test.ts',
  'packages/http-app/test/admin-credentials.test.ts',
  'packages/http-app/test/admin-resources.test.ts',
  'packages/http-app/test/review-fixes.test.ts',
];

export default defineProject({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: at('./wrangler.jsonc') },
      miniflare: {
        bindings: {
          MB_MASTER_KEY: TEST_MASTER_KEY,
          MB_PUBLIC_URL: 'https://mcp.example.test',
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
      '@mirakl-bridge/http-app': src('http-app'),
      '@mirakl-bridge/storage-sqlite': at('./test/d1-shim.ts'),
    },
  },
  test: {
    name: 'worker',
    dir: at('../..'),
    include: ['apps/worker/test/**/*.test.ts', ...SHARED_SUITES],
    testTimeout: 60_000,
  },
});
