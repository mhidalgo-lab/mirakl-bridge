// SPDX-License-Identifier: Apache-2.0
// Tests under workerd (P3-06): the Worker's own tests, the storage contract suite on D1, and the Phase 2 HTTP suites
// (isolation, auth, limits, pass-through, admin…) running unchanged on D1. They build their app through
// `openSqliteStorage(':memory:')`, which this project aliases to a D1 shim that starts every harness on an empty
// database (test/d1-shim.ts).
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { cloudflareTest } from '@cloudflare/vitest-plugin';
import { defineProject } from 'vitest/config';
import { FakeMirakl } from '../../packages/core/test/harness/index.ts';
import { buildWorkerBundle } from './test/support/bundle.ts';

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
  'packages/http-app/test/security-events.test.ts',
  'packages/http-app/test/audit.test.ts',
  'packages/http-app/test/writes.test.ts',
  'packages/http-app/test/query-cache.test.ts',
  'packages/http-app/test/admin.test.ts',
  'packages/http-app/test/admin-hardening.test.ts',
  'packages/http-app/test/admin-credentials.test.ts',
  'packages/http-app/test/admin-resources.test.ts',
  'packages/http-app/test/review-fixes.test.ts',
  'packages/http-app/test/bootstrap-link.test.ts',
  'packages/http-app/test/panel-signin.test.ts',
  'packages/http-app/test/panel-guards.test.ts',
  'packages/http-app/test/panel-audit.test.ts',
  'packages/http-app/test/panel-assurance.test.ts',
  'packages/http-app/test/end-all-sessions.test.ts',
  'packages/http-app/test/personal-workspace.test.ts',
  'packages/http-app/test/panel-account.test.ts',
  'packages/http-app/test/oauth-flow.test.ts',
  'packages/http-app/test/oauth-token.test.ts',
  'packages/http-app/test/e2e/oauth-sdk-client.test.ts',
];

/**
 * Two more isolates of the Worker for the cross-isolate tests (P3-04): the real entry, bundled, as two separate Workers
 * bound to the same D1 database as the Worker under test. They reach Mirakl through the fake instance below, which
 * answers after UPSTREAM_DELAY_MS so that requests overlap in time.
 */
export const ISOLATES = ['isolate-a', 'isolate-b'] as const;
const UPSTREAM_DELAY_MS = 600;
const bundlePath = buildWorkerBundle(at('.'));
const fakeUpstream = new FakeMirakl();
const sharedDatabase = '00000000-0000-0000-0000-000000000000';

const isolateWorker = (name: string) => ({
  name,
  compatibilityDate: '2026-12-01',
  modules: [{ type: 'ESModule' as const, path: bundlePath }],
  d1Databases: { DB: sharedDatabase },
  bindings: {
    MB_MASTER_KEY: TEST_MASTER_KEY,
    MB_PUBLIC_URL: 'https://mcp.example.test',
    MB_PLAN: 'paid',
    MB_CONCURRENCY: '2',
  },
  outboundService: async (request: Request): Promise<Response> => {
    await new Promise((resolve) => setTimeout(resolve, UPSTREAM_DELAY_MS));
    return fakeUpstream.fetch(request.url, {
      method: request.method,
      headers: Object.fromEntries(request.headers),
    });
  },
});

export default defineProject({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: at('./wrangler.jsonc') },
      miniflare: {
        // A second D1 database stands in for the `serve` database in the migration round trip (test/migration.test.ts).
        d1Databases: ['SRC'],
        bindings: {
          MB_MASTER_KEY: TEST_MASTER_KEY,
          MB_PUBLIC_URL: 'https://mcp.example.test',
        },
        serviceBindings: Object.fromEntries(ISOLATES.map((n) => [n.toUpperCase().replace('-', '_'), n])),
        workers: ISOLATES.map(isolateWorker),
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
