// SPDX-License-Identifier: Apache-2.0
// Helpers of the serve/admin tests: run `main` in process with captured output, a scratch database, and free ports.
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { generateMasterKey } from '@mirakl-bridge/auth';
import { FAKE_OPERATOR_KEY } from '../../../packages/core/test/harness/index.ts';
import { main } from '../src/main.ts';

export interface Result {
  readonly code: number | 'serving';
  readonly out: string;
  readonly err: string;
  /** stdout parsed as JSON (when it is). */
  // biome-ignore lint/suspicious/noExplicitAny: the API's JSON, shaped by each test
  json(): any;
}

export async function cli(
  args: readonly string[],
  env: Record<string, string>,
  stdin?: string | (Readable & { isTTY?: boolean; setRawMode?: (m: boolean) => unknown }),
): Promise<Result> {
  const out: string[] = [];
  const err: string[] = [];
  const input = typeof stdin === 'string' ? Readable.from([stdin]) : stdin;
  const code = await main(args, {
    env,
    out: (t) => out.push(t),
    err: (t) => err.push(t),
    ...(input === undefined ? {} : { stdin: input }),
  });
  const o = out.join('\n');
  return { code, out: o, err: err.join('\n'), json: () => JSON.parse(o) };
}

export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const port = (s.address() as { port: number }).port;
      s.close(() => resolve(port));
    });
  });
}

export interface Scratch {
  readonly dir: string;
  readonly env: Record<string, string>;
  readonly masterKey: string;
  cleanup(): void;
}

/** A scratch directory with a database path, a fresh master key and test-mode settings pointing at `endpoint`. */
export function scratch(endpoint?: string, extra: Record<string, string> = {}): Scratch {
  const dir = mkdtempSync(join(tmpdir(), 'mb-cli-test-'));
  const masterKey = generateMasterKey(1);
  const env: Record<string, string> = {
    PATH: process.env['PATH'] ?? '',
    MB_DATABASE: join(dir, 'bridge.db'),
    MB_MASTER_KEY: masterKey,
    MB_TEST_MODE: 'true',
    ...(endpoint === undefined ? {} : { MB_TEST_ENDPOINT: endpoint }),
    ...extra,
  };
  return { dir, env, masterKey, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

export const INSTANCE_URL = 'https://harbor-lane.mirakl.net';
export const OPERATOR_KEY = FAKE_OPERATOR_KEY;

/** init + instance + credential + workspace + user + grant, all through the CLI. Returns the admin token. */
export async function seed(env: Record<string, string>): Promise<{ adminToken: string }> {
  const init = await cli(
    ['admin', 'init', '--name', 'Ada Owner', '--email', 'ada@harbor-lane.example', '--json'],
    env,
  );
  if (init.code !== 0) throw new Error(`init failed: ${init.err}`);
  const steps: Array<[string[], string | undefined]> = [
    [['admin', 'instance', 'add', '--name', 'harbor', '--url', INSTANCE_URL], undefined],
    [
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
      `${OPERATOR_KEY}\n`,
    ],
    [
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
      undefined,
    ],
    [['admin', 'user', 'add', '--name', 'Grace Member', '--email', 'grace@harbor-lane.example'], undefined],
    [['admin', 'grant', 'add', '--workspace', 'harbor', '--user', 'grace@harbor-lane.example'], undefined],
  ];
  for (const [args, input] of steps) {
    const r = await cli(args, env, input);
    if (r.code !== 0) throw new Error(`${args.slice(0, 3).join(' ')} failed: ${r.err}`);
  }
  return { adminToken: init.json().token as string };
}
