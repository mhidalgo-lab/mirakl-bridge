// SPDX-License-Identifier: Apache-2.0
// Playwright configuration. Run it through `pnpm e2e` (e2e/stack.ts), which starts the server and the fakes and passes
// their addresses in E2E_* variables. Two projects run the same specs: with JavaScript and without it.
import { defineConfig, devices } from '@playwright/test';

const baseURL = process.env['E2E_BASE_URL'] ?? 'http://127.0.0.1:0';

export default defineConfig({
  testDir: '.',
  testMatch: '*.spec.ts',
  // The specs share one server and tell a story (the owner sets things up, then the member uses them).
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 30_000,
  expect: { timeout: 5_000 },
  reporter: process.env['CI'] ? [['list'], ['github']] : [['list']],
  outputDir: '../node_modules/.cache/e2e-results',
  use: {
    baseURL,
    ...devices['Desktop Chrome'],
    viewport: { width: 1200, height: 800 },
    deviceScaleFactor: 1,
    locale: 'en-US',
    timezoneId: 'UTC',
    colorScheme: 'light',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    { name: 'js', use: { javaScriptEnabled: true } },
    { name: 'nojs', use: { javaScriptEnabled: false } },
  ],
});
