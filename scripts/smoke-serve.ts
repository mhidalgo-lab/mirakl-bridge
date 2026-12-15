// SPDX-License-Identifier: Apache-2.0
// pnpm smoke:serve — the built CLI as an operator would use it: generate a key, set up a database, add an instance,
// credential, workspace, user and grant, make a device token, start `serve` and call `whoami` over MCP on HTTP. Then
// checks that no secret reached any output it should not. Run after `pnpm build`.
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { serveFake } from '../apps/cli/test/fake-server.ts';
import { FAKE_OPERATOR_KEY, FakeMirakl } from '../packages/core/test/harness/index.ts';
import { BIN, freePort, runCli } from './cli-harness.ts';

if (!existsSync(BIN)) {
  console.error('smoke:serve: apps/cli/dist/index.mjs is missing. Run pnpm build first.');
  process.exit(1);
}

const failures: string[] = [];
const check = (ok: boolean, what: string): void => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`);
  if (!ok) failures.push(what);
};

const dir = mkdtempSync(join(tmpdir(), 'mb-smoke-serve-'));
const upstream = await serveFake(new FakeMirakl());
const port = await freePort();
const outputs: string[] = [];
const base: Record<string, string> = {
  PATH: process.env['PATH'] ?? '',
  MB_DATABASE: join(dir, 'bridge.db'),
  MB_PUBLIC_URL: `http://127.0.0.1:${port}`,
  MB_LISTEN: `127.0.0.1:${port}`,
  MB_TEST_MODE: 'true',
  MB_TEST_ENDPOINT: upstream.endpoint,
};

/** Runs a command, requires success and keeps its output for the secret scan (minus what the step is meant to print). */
async function step(
  what: string,
  args: string[],
  env: Record<string, string>,
  input?: string,
  secretOutput = false,
): Promise<string> {
  const r = await runCli(args, env, input);
  check(r.code === 0, what);
  if (r.code !== 0) console.error(r.stderr);
  outputs.push(r.stderr);
  if (!secretOutput) outputs.push(r.stdout);
  return r.stdout.trim();
}

let server: ReturnType<typeof spawn> | undefined;
let serverErr = '';
try {
  const key = await step(
    'admin key generate',
    ['admin', 'key', 'generate'],
    { PATH: base['PATH'] as string },
    undefined,
    true,
  );
  const env = { ...base, MB_MASTER_KEY: key, MIRAKL_KEY: FAKE_OPERATOR_KEY };
  const adminToken = await step(
    'admin init',
    ['admin', 'init', '--name', 'Ada Owner', '--email', 'ada@harbor-lane.example', '--token-only'],
    env,
    undefined,
    true,
  );
  await step(
    'instance add',
    ['admin', 'instance', 'add', '--name', 'harbor', '--url', 'https://harbor-lane.mirakl.net'],
    env,
  );
  await step(
    'credential add (secret on stdin)',
    [
      'admin',
      'credential',
      'add',
      '--instance',
      'harbor',
      '--name',
      'operator',
      '--role',
      'operator',
      '--secret-stdin',
    ],
    env,
    `${FAKE_OPERATOR_KEY}\n`,
  );
  await step(
    'workspace add',
    [
      'admin',
      'workspace',
      'add',
      '--slug',
      'harbor',
      '--name',
      'Harbor Lane',
      '--instance',
      'harbor',
      '--credential',
      'operator',
    ],
    env,
  );
  await step(
    'user add',
    ['admin', 'user', 'add', '--name', 'Grace Member', '--email', 'grace@harbor-lane.example'],
    env,
  );
  await step(
    'grant add (shop allowlist 2001)',
    [
      'admin',
      'grant',
      'add',
      '--workspace',
      'harbor',
      '--user',
      'grace@harbor-lane.example',
      '--shop-ids',
      '2001',
    ],
    env,
  );
  const deviceToken = await step(
    'token create',
    [
      'admin',
      'token',
      'create',
      '--user',
      'grace@harbor-lane.example',
      '--workspace',
      'harbor',
      '--name',
      'smoke',
      '--token-only',
    ],
    env,
    undefined,
    true,
  );
  check(deviceToken.startsWith('mbd_') && adminToken.startsWith('mba_'), 'tokens have their prefixes');

  // Serve.
  server = spawn(process.execPath, [BIN, 'serve'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let serverOut = '';
  server.stdout?.on('data', (d: Buffer) => {
    serverOut += d.toString();
  });
  const ready = new Promise<void>((resolve, reject) => {
    server?.stderr?.on('data', (d: Buffer) => {
      serverErr += d.toString();
      if (serverErr.includes('"msg":"serving"')) resolve();
    });
    server?.once('exit', (code) => reject(new Error(`serve exited early (${code}): ${serverErr}`)));
    setTimeout(() => reject(new Error('serve did not start within 20 s')), 20_000).unref();
  });
  await ready;
  check(true, 'serve is listening');
  const health = await fetch(`http://127.0.0.1:${port}/healthz`);
  check(health.status === 200 && (await health.text()) === 'ok', '/healthz answers ok');

  const client = new Client({ name: 'smoke', version: '0.0.0' });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/w/harbor/mcp`), {
      requestInit: { headers: { authorization: `Bearer ${deviceToken}` } },
    }),
  );
  const result = (await client.callTool({ name: 'whoami', arguments: {} })) as {
    isError?: boolean;
    content: Array<{ text?: string }>;
  };
  const text = result.content.map((c) => c.text ?? '').join('\n');
  check(
    result.isError !== true && /connection check ok/.test(text) && text.includes('<untrusted-data'),
    'whoami over HTTP with the device token',
  );
  outputs.push(text);
  // The grant lists shop 2001 only: a call for another shop is refused by the server, before any Mirakl request.
  const foreign = (await client.callTool({ name: 'search_orders', arguments: { shop_ids: [2002] } })) as {
    isError?: boolean;
    content: Array<{ text?: string }>;
    _meta?: Record<string, unknown>;
  };
  const foreignText = foreign.content.map((c) => c.text ?? '').join('\n');
  check(
    foreign.isError === true && JSON.stringify(foreign).includes('MB_SHOP_NOT_GRANTED'),
    'a shop outside the grant is refused (MB_SHOP_NOT_GRANTED)',
  );
  outputs.push(foreignText);
  const own = (await client.callTool({ name: 'search_orders', arguments: { shop_ids: [2001] } })) as {
    isError?: boolean;
    content: Array<{ text?: string }>;
  };
  check(own.isError !== true, 'a shop inside the grant is served');
  outputs.push(own.content.map((c) => c.text ?? '').join('\n'));
  await client.close().catch(() => undefined);

  const denied = await fetch(`http://127.0.0.1:${port}/w/harbor/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: '{}',
  });
  check(denied.status === 401, 'no token: 401');

  const stopped = new Promise<number | null>((resolve) => server?.once('exit', (code) => resolve(code)));
  server.kill('SIGTERM');
  const code = await stopped;
  check(code === 0, `serve stops on SIGTERM with exit code 0 (${code})`);
  outputs.push(serverErr, serverOut);

  const everything = outputs.join('\n');
  for (const [name, secret] of [
    ['master key', key],
    ['Mirakl API key', FAKE_OPERATOR_KEY],
    ['admin token', adminToken],
    ['device token', deviceToken],
  ] as const)
    check(!everything.includes(secret), `the ${name} appears in no output it should not`);
  // Any master key or token shape, not only the ones this script knows: nothing printed or logged may carry one,
  // except what a step is meant to print (those outputs were not collected).
  check(
    !/\bmb[ad]_[A-Za-z0-9_-]{30,}/.test(everything) && !/\bv\d+:[A-Za-z0-9_-]{40,}/.test(everything),
    'no token or master key of any kind appears in a collected output or the server log',
  );
} catch (error) {
  check(false, `unexpected: ${error instanceof Error ? error.message : String(error)}`);
  if (serverErr !== '') console.error(serverErr);
} finally {
  server?.kill('SIGKILL');
  await upstream.close();
  rmSync(dir, { recursive: true, force: true });
}
if (failures.length > 0) process.exitCode = 1;
