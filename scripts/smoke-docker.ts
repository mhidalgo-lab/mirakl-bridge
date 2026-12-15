// SPDX-License-Identifier: Apache-2.0
// pnpm smoke:docker — the container image as an operator would run it: `admin` commands against a fresh volume, then
// `serve` with a read-only root filesystem and every capability dropped, `whoami` over MCP with a device token, a clean
// stop, and a scan of the container logs for secrets.
//   pnpm smoke:docker                 builds docker/Dockerfile as mirakl-bridge:smoke first
//   pnpm smoke:docker --image TAG     tests an image that already exists (what CI does after its own build)
// The fake Mirakl instance runs in a sidecar container of the same image; the admin and serve containers join its
// network namespace, so MB_TEST_ENDPOINT is a loopback address as the server requires. Without Docker the script says
// so and exits 0, except in CI (CI=true), where a missing Docker is a failure.
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { FAKE_OPERATOR_KEY } from '../packages/core/test/harness/index.ts';
import { freePort } from './cli-harness.ts';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

interface Run {
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

function docker(args: readonly string[], input?: string): Promise<Run> {
  return new Promise((resolve) => {
    const child = spawn('docker', args, { stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d: Buffer) => {
      stdout += d.toString();
    });
    child.stderr.on('data', (d: Buffer) => {
      stderr += d.toString();
    });
    child.on('error', (e) => resolve({ code: 127, stdout, stderr: `${stderr}${e.message}` }));
    child.on('close', (code) => resolve({ code, stdout, stderr }));
    child.stdin.on('error', () => undefined);
    child.stdin.end(input ?? '');
  });
}

if ((await docker(['info', '--format', '{{.ServerVersion}}'])).code !== 0) {
  if (process.env['CI'] === 'true') {
    console.error('smoke:docker: Docker is not available, and CI must not skip this check.');
    process.exit(1);
  }
  console.log('smoke:docker: Docker is not available here; skipped (CI runs it).');
  process.exit(0);
}

const argv = process.argv.slice(2);
const imageFlag = argv.indexOf('--image');
const given = imageFlag >= 0 ? argv[imageFlag + 1] : process.env['MB_DOCKER_IMAGE'];
const image = given ?? 'mirakl-bridge:smoke';

const failures: string[] = [];
const check = (ok: boolean, what: string): void => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`);
  if (!ok) failures.push(what);
};

const id = randomBytes(4).toString('hex');
const names = { fake: `mb-smoke-fake-${id}`, serve: `mb-smoke-serve-${id}`, volume: `mb-smoke-data-${id}` };
const outputs: string[] = [];
const port = await freePort();
let adminToken = '';
let deviceToken = '';
let key = '';

// What every container of the image gets: no writable root, no capabilities, no privilege escalation.
const hardened = ['--read-only', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges'];

async function main(): Promise<void> {
  if (given === undefined) {
    console.log(`building ${image} …`);
    const built = await docker(['build', '-f', 'docker/Dockerfile', '-t', image, ROOT]);
    check(built.code === 0, 'docker build');
    if (built.code !== 0) throw new Error(built.stderr.slice(-2000));
  }
  const inspect = await docker([
    'image',
    'inspect',
    image,
    '--format',
    '{{.Config.User}}|{{json .Config.Volumes}}|{{json .Config.ExposedPorts}}',
  ]);
  check(inspect.code === 0, `image ${image} exists`);
  const [user, volumes, ports] = inspect.stdout.trim().split('|');
  check(user === '65532:65532', `runs as 65532:65532 (${user})`);
  check((volumes ?? '').includes('/data'), 'declares the /data volume');
  check((ports ?? '').includes('8787/tcp'), 'exposes 8787');

  check((await docker(['volume', 'create', names.volume])).code === 0, 'create a fresh volume');

  // The fake Mirakl instance. The published port belongs to this container: the others share its network.
  const fake = await docker([
    'run',
    '-d',
    '--name',
    names.fake,
    ...hardened,
    '-p',
    `127.0.0.1:${port}:8787`,
    '-v',
    `${ROOT}:/repo:ro`,
    '--entrypoint',
    '/nodejs/bin/node',
    image,
    '/repo/scripts/smoke-docker-fake.ts',
  ]);
  check(fake.code === 0, 'start the fake Mirakl instance');
  if (fake.code !== 0) throw new Error(fake.stderr);
  let endpoint = '';
  for (let i = 0; i < 50 && endpoint === ''; i++) {
    const logs = await docker(['logs', names.fake]);
    endpoint = /^endpoint (\S+)$/m.exec(logs.stdout)?.[1] ?? '';
    if (endpoint === '') await new Promise((r) => setTimeout(r, 200));
  }
  check(endpoint !== '', 'the fake instance is listening');
  if (endpoint === '') throw new Error((await docker(['logs', names.fake])).stderr);

  const common = [
    '-e',
    'MB_TEST_MODE=true',
    '-e',
    `MB_TEST_ENDPOINT=${endpoint}`,
    '-e',
    `MB_PUBLIC_URL=http://127.0.0.1:${port}`,
  ];
  /** `docker run … admin <args>` on the volume; secrets go in through -e NAME (value from this process's env) or stdin. */
  async function admin(
    what: string,
    args: string[],
    extraEnv: Record<string, string> = {},
    input?: string,
    secretOutput = false,
  ): Promise<string> {
    const envArgs = Object.entries(extraEnv).flatMap(([k]) => ['-e', k]);
    const r = await new Promise<Run>((resolve) => {
      const child = spawn(
        'docker',
        [
          'run',
          '--rm',
          '-i',
          ...hardened,
          '--network',
          `container:${names.fake}`,
          '-v',
          `${names.volume}:/data`,
          ...common,
          ...envArgs,
          image,
          'admin',
          ...args,
        ],
        { stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, ...extraEnv } },
      );
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (d: Buffer) => {
        stdout += d.toString();
      });
      child.stderr.on('data', (d: Buffer) => {
        stderr += d.toString();
      });
      child.on('close', (code) => resolve({ code, stdout, stderr }));
      child.stdin.end(input ?? '');
    });
    check(r.code === 0, what);
    if (r.code !== 0) console.error(r.stderr);
    outputs.push(r.stderr);
    if (!secretOutput) outputs.push(r.stdout);
    return r.stdout.trim();
  }

  key = await admin('admin key generate', ['key', 'generate'], {}, undefined, true);
  check(/^v1:[A-Za-z0-9_-]{43}$/.test(key.split('\n').pop() ?? ''), 'the master key has its format');
  key = (key.split('\n').pop() ?? '').trim();
  const env = { MB_MASTER_KEY: key };
  adminToken = await admin(
    'admin init',
    ['init', '--name', 'Ada Owner', '--email', 'ada@harbor-lane.example', '--token-only'],
    env,
    undefined,
    true,
  );
  await admin(
    'instance add',
    ['instance', 'add', '--name', 'harbor', '--url', 'https://harbor-lane.mirakl.net'],
    env,
  );
  await admin(
    'credential add (secret on stdin)',
    [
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
  await admin(
    'workspace add',
    [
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
  await admin(
    'user add',
    ['user', 'add', '--name', 'Grace Member', '--email', 'grace@harbor-lane.example'],
    env,
  );
  await admin(
    'grant add',
    ['grant', 'add', '--workspace', 'harbor', '--user', 'grace@harbor-lane.example'],
    env,
  );
  deviceToken = await admin(
    'token create',
    [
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

  // Serve: read-only root, the volume as the only writable path.
  const started = await docker([
    'run',
    '-d',
    '--name',
    names.serve,
    ...hardened,
    '--network',
    `container:${names.fake}`,
    '-v',
    `${names.volume}:/data`,
    '--health-interval',
    '2s',
    '--health-start-period',
    '1s',
    ...common,
    '-e',
    `MB_MASTER_KEY=${key}`,
    image,
  ]);
  check(started.code === 0, 'start serve with --read-only');
  if (started.code !== 0) throw new Error(started.stderr);
  const ro = await docker(['inspect', names.serve, '--format', '{{.HostConfig.ReadonlyRootfs}}']);
  check(ro.stdout.trim() === 'true', 'the root filesystem is read-only');

  let health = '';
  for (let i = 0; i < 60 && health !== 'healthy'; i++) {
    health = (
      await docker([
        'inspect',
        names.serve,
        '--format',
        '{{.State.Status}}/{{if .State.Health}}{{.State.Health.Status}}{{end}}',
      ])
    ).stdout.trim();
    if (health.startsWith('exited')) break;
    if (health !== 'running/healthy') await new Promise((r) => setTimeout(r, 1000));
    else health = 'healthy';
  }
  check(health === 'healthy', `the HEALTHCHECK reports healthy (${health})`);
  const hz = await fetch(`http://127.0.0.1:${port}/healthz`);
  check(hz.status === 200 && (await hz.text()) === 'ok', '/healthz answers ok through the published port');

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
  await client.close().catch(() => undefined);
  const denied = await fetch(`http://127.0.0.1:${port}/w/harbor/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: '{}',
  });
  check(denied.status === 401, 'no token: 401');

  const stopped = await docker(['stop', '--time', '15', names.serve]);
  check(stopped.code === 0, 'docker stop');
  const exit = await docker(['inspect', names.serve, '--format', '{{.State.ExitCode}}']);
  check(exit.stdout.trim() === '0', `serve exits 0 on SIGTERM (${exit.stdout.trim()})`);

  const logs = await docker(['logs', names.serve]);
  check(/"msg":"serving"/.test(logs.stderr + logs.stdout), 'the log says serving');
  outputs.push(logs.stdout, logs.stderr, (await docker(['logs', names.fake])).stdout);
  const everything = outputs.join('\n');
  for (const [name, secret] of [
    ['master key', key],
    ['Mirakl API key', FAKE_OPERATOR_KEY],
    ['admin token', adminToken],
    ['device token', deviceToken],
  ] as const)
    check(secret !== '' && !everything.includes(secret), `the ${name} appears in no container output`);
}

try {
  await main();
} catch (error) {
  check(false, `unexpected: ${error instanceof Error ? error.message : String(error)}`);
} finally {
  await docker(['rm', '-f', names.serve]);
  await docker(['rm', '-f', names.fake]);
  await docker(['volume', 'rm', '-f', names.volume]);
}
if (failures.length > 0) process.exitCode = 1;
