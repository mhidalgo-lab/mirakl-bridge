// SPDX-License-Identifier: Apache-2.0
// The stack the browser suite runs against: the BUILT CLI (`serve`) on a temp SQLite file with a master key, the fake
// marketplace (as smoke:serve does) and the fake identity provider on loopback ports. Nothing is built here: run
// `pnpm build` first. Usage (through package.json):
//   pnpm e2e                    both projects (JavaScript on, then off), each against a fresh stack
//   pnpm e2e:screenshots        the same, and the JavaScript-on run refreshes docs/guide/img/panel/*.png
//   node e2e/stack.ts --serve   only the stack, until interrupted; the details go to the file named by --info
// Everything after `--` goes to `playwright test`.
import { type ChildProcess, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { serveFake } from '../apps/cli/test/fake-server.ts';
import { FAKE_CLIENT_ID, FAKE_CLIENT_SECRET } from '../packages/auth/test/harness/fake-idp.ts';
import { FAKE_OPERATOR_KEY, FakeMirakl } from '../packages/core/test/harness/index.ts';
import { BIN, freePort, runCli } from '../scripts/cli-harness.ts';
import { serveFakeIdp } from './fake-idp-server.ts';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const args = process.argv.slice(2);
const dash = args.indexOf('--');
const own = dash === -1 ? args : args.slice(0, dash);
const passthrough = dash === -1 ? [] : args.slice(dash + 1);
const flag = (name: string): boolean => own.includes(`--${name}`);
const value = (name: string): string | undefined => {
  const i = own.indexOf(`--${name}`);
  return i === -1 ? undefined : own[i + 1];
};

if (!existsSync(BIN)) {
  console.error('e2e: apps/cli/dist/index.mjs is missing. Run pnpm build first.');
  process.exit(1);
}

interface Stack {
  readonly env: Record<string, string>;
  stop(): Promise<void>;
}

/** Starts a fresh stack; `env` is what the specs need to know. */
async function startStack(): Promise<Stack> {
  const dir = mkdtempSync(join(tmpdir(), 'mb-e2e-'));
  const upstream = await serveFake(new FakeMirakl());
  const idp = await serveFakeIdp();
  const port = await freePort();
  const publicUrl = `http://127.0.0.1:${port}`;
  const base: Record<string, string> = {
    PATH: process.env['PATH'] ?? '',
    MB_DATABASE: join(dir, 'bridge.db'),
    MB_PUBLIC_URL: publicUrl,
    MB_LISTEN: `127.0.0.1:${port}`,
    MB_TEST_MODE: 'true',
    MB_TEST_ENDPOINT: upstream.endpoint,
    MB_OIDC_ISSUER: idp.issuer,
    MB_OIDC_CLIENT_ID: FAKE_CLIENT_ID,
    MB_OIDC_CLIENT_SECRET: FAKE_CLIENT_SECRET,
    MB_OIDC_LABEL: 'Harbor Lane sign-in',
    MB_LOG_LEVEL: 'info',
  };
  const key = (await runCli(['admin', 'key', 'generate'], { PATH: base['PATH'] as string })).stdout.trim();
  const env = { ...base, MB_MASTER_KEY: key };
  const code = await runCli(['admin', 'setup-code'], env);
  if (code.code !== 0) throw new Error(`admin setup-code failed: ${code.stderr}`);
  const setupCode = code.stdout.trim();

  const server: ChildProcess = spawn(process.execPath, [BIN, 'serve'], {
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  await new Promise<void>((resolve, reject) => {
    server.stderr?.on('data', (d: Buffer) => {
      log += d.toString();
      if (log.includes('"msg":"serving"')) resolve();
    });
    server.once('exit', (c) => reject(new Error(`serve exited early (${c}): ${log}`)));
    setTimeout(() => reject(new Error(`serve did not start within 20 s: ${log}`)), 20_000).unref();
  });
  return {
    env: {
      E2E_BASE_URL: publicUrl,
      E2E_IDP_URL: idp.issuer,
      E2E_SETUP_CODE: setupCode,
      E2E_OPERATOR_KEY: FAKE_OPERATOR_KEY,
    },
    async stop() {
      server.removeAllListeners('exit');
      server.kill('SIGTERM');
      await idp.close();
      await upstream.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

function runPlaywright(extra: string[], env: Record<string, string>): Promise<number> {
  return new Promise((resolve) => {
    const child = spawn(
      'pnpm',
      ['exec', 'playwright', 'test', '--config', 'e2e/playwright.config.ts', ...extra, ...passthrough],
      {
        cwd: ROOT,
        stdio: 'inherit',
        env: { ...process.env, ...env },
      },
    );
    child.on('close', (c) => resolve(c ?? 1));
  });
}

let failed = false;
if (flag('serve')) {
  const stack = await startStack();
  const info = value('info');
  if (info !== undefined) writeFileSync(info, JSON.stringify(stack.env));
  console.log(JSON.stringify(stack.env));
  const stop = (): void => {
    void stack.stop().then(() => process.exit(0));
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  await new Promise(() => undefined);
} else {
  const projects = flag('only-js') ? ['js'] : flag('only-nojs') ? ['nojs'] : ['js', 'nojs'];
  for (const project of projects) {
    const stack = await startStack();
    try {
      const code = await runPlaywright(['--project', project], {
        ...stack.env,
        ...(flag('screenshots') && project === 'js' ? { E2E_SCREENSHOTS: '1' } : {}),
      });
      if (code !== 0) failed = true;
    } finally {
      await stack.stop();
    }
  }
}
process.exit(failed ? 1 : 0);
