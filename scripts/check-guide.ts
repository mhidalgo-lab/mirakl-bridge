// SPDX-License-Identifier: Apache-2.0
// pnpm check:guide — runs the commands of docs/guide/self-hosting.md. Every ```sh block directly preceded by an
// `<!-- check-guide -->` comment is extracted and run in order, as one bash session in a scratch directory, with the
// built CLI on PATH as `mirakl-bridge` and an invented marketplace on loopback as the instance. Fails on a non-zero
// exit, or when a secret shows up in the output. Run after `pnpm build`.
//
// A foreground server cannot be a plain command in a session, so the session rewrites three things in the blocks:
//   - the line `mirakl-bridge serve` (a trailing comment is fine) starts the server in the background (stopping a running one first: a restart) and
//     waits for /healthz;
//   - a line starting with `# Stop the server` stops it (in the guide this is the reader's Ctrl-C or service stop);
//   - the guide's default listen address 127.0.0.1:8787 becomes a free port, so a busy 8787 does not fail the check;
//   - the guide's example public address (https://mirakl-bridge.example.com) becomes the loopback server's, so the
//     Host check, the admin CLI and curl all talk to the server the check started.
// The server's log goes to a file that is scanned for secrets like every other output. After each block the values of
// the secret-bearing variables (master keys, tokens, the Mirakl keys) are recorded and must appear in no output.
import { spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { serveFake } from '../apps/cli/test/fake-server.ts';
import { FAKE_OPERATOR_KEY, FAKE_SELLER_KEY, FakeMirakl } from '../packages/core/test/harness/index.ts';
import { BIN, freePort } from './cli-harness.ts';

const GUIDE = fileURLToPath(new URL('../docs/guide/self-hosting.md', import.meta.url));
const MARK = '<!-- check-guide -->';
const GUIDE_LISTEN = '127.0.0.1:8787';
const GUIDE_PUBLIC_URL = 'https://mirakl-bridge.example.com';
const GUIDE_PUBLIC_HOST = 'mirakl-bridge.example.com';
/** Variables whose values must never show up in an output (the guide captures tokens instead of printing them). */
const SECRET_VARS = [
  'MB_MASTER_KEY',
  'MB_MASTER_KEY_PREVIOUS',
  'MB_ADMIN_TOKEN',
  'MIRAKL_BRIDGE_TOKEN',
  'OWNER_TOKEN',
  'LINUS_TOKEN',
  'MIRAKL_API_KEY',
  'MIRAKL_SELLER_KEY',
] as const;
const TIMEOUT_MS = 300_000;

/** The shell prelude: server control functions and the secret recorder. `$PORT` and `$WORK` come from the checker. */
export const PRELUDE = `
SERVE_PID=
stop_serve() {
  if [ -n "$SERVE_PID" ]; then
    kill -TERM "$SERVE_PID" 2>/dev/null || true
    wait "$SERVE_PID" 2>/dev/null || true
    SERVE_PID=
  fi
}
start_serve() {
  stop_serve
  mirakl-bridge serve 2>>"$WORK/serve.log" &
  SERVE_PID=$!
  for _ in $(seq 1 150); do
    if curl -fsS --max-time 2 "http://127.0.0.1:$PORT/healthz" >/dev/null 2>&1; then return 0; fi
    if ! kill -0 "$SERVE_PID" 2>/dev/null; then echo "serve exited early" >&2; cat "$WORK/serve.log" >&2; return 1; fi
    sleep 0.2
  done
  echo "serve did not become healthy" >&2
  return 1
}
record_secrets() {
  for name in ${SECRET_VARS.join(' ')} $(compgen -v | grep -E '(TOKEN|_KEY|SECRET)$' || true); do
    value="\${!name:-}"
    if [ -n "$value" ]; then printf '%s\\n' "$value" >>"$WORK/secrets.txt"; fi
  done
}
trap stop_serve EXIT
`;

/** The block's code with the session's rewrites applied (see the header comment). */
export function transformBlock(code: string, port: number): string {
  return code
    .split(GUIDE_LISTEN)
    .join(`127.0.0.1:${port}`)
    .split(GUIDE_PUBLIC_URL)
    .join(`http://127.0.0.1:${port}`)
    .split(GUIDE_PUBLIC_HOST)
    .join(`127.0.0.1:${port}`)
    .split('\n')
    .map((line) => {
      if (/^mirakl-bridge serve(\s+#.*)?$/.test(line.trim())) return 'start_serve';
      if (/^#\s*Stop the server\b/.test(line.trim())) return 'stop_serve';
      return line;
    })
    .join('\n');
}

export interface Block {
  readonly line: number;
  readonly code: string;
}

/** The fenced sh blocks marked with the comment on the line(s) before the fence. */
export function extractBlocks(markdown: string): Block[] {
  const lines = markdown.split('\n');
  const blocks: Block[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (lines[i]?.trim() !== MARK) continue;
    let j = i + 1;
    while (j < lines.length && lines[j]?.trim() === '') j++;
    if (lines[j]?.trim() !== '```sh')
      throw new Error(`line ${i + 1}: ${MARK} must be followed by a \`\`\`sh block`);
    const start = j + 1;
    let end = start;
    while (end < lines.length && lines[end]?.trim() !== '```') end++;
    if (end >= lines.length) throw new Error(`line ${j + 1}: the sh block is not closed`);
    blocks.push({ line: j + 1, code: lines.slice(start, end).join('\n') });
    i = end;
  }
  return blocks;
}

async function main(): Promise<number> {
  if (!existsSync(BIN)) {
    console.error('check:guide: apps/cli/dist/index.mjs is missing. Run pnpm build first.');
    return 1;
  }
  const blocks = extractBlocks(readFileSync(GUIDE, 'utf8'));
  if (blocks.length < 15) {
    console.error(`check:guide: found ${blocks.length} marked blocks in the guide; expected at least 15.`);
    return 1;
  }
  const dir = mkdtempSync(join(tmpdir(), 'mb-guide-'));
  const upstream = await serveFake(new FakeMirakl());
  try {
    const bin = join(dir, 'bin');
    mkdirSync(bin);
    writeFileSync(join(bin, 'mirakl-bridge'), `#!/bin/sh\nexec "${process.execPath}" "${BIN}" "$@"\n`);
    chmodSync(join(bin, 'mirakl-bridge'), 0o755);
    const work = join(dir, 'work');
    mkdirSync(work);
    const port = await freePort();
    const script = [
      'set -euo pipefail',
      PRELUDE,
      ...blocks.map(
        (b, n) =>
          `echo "### block ${n + 1} (guide line ${b.line})" >&2\n${transformBlock(b.code, port)}\nrecord_secrets`,
      ),
    ].join('\n');
    const env = {
      PATH: `${bin}:${process.env['PATH'] ?? ''}`,
      HOME: dir,
      PORT: String(port),
      WORK: work,
      // What a reader sets in step 1, pointed at the invented marketplace.
      MIRAKL_URL: 'https://harbor-lane.mirakl.net',
      MIRAKL_API_KEY: FAKE_OPERATOR_KEY,
      // A shop's own key, for the seller and pass-through examples.
      MIRAKL_SELLER_KEY: FAKE_SELLER_KEY,
      MB_TEST_MODE: 'true',
      MB_TEST_ENDPOINT: upstream.endpoint,
    };
    const child = spawn('bash', ['-c', script], { cwd: work, env, stdio: ['ignore', 'pipe', 'pipe'] });
    const timer = setTimeout(() => child.kill('SIGKILL'), TIMEOUT_MS);
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d: Buffer) => {
      stdout += d.toString();
    });
    child.stderr.on('data', (d: Buffer) => {
      stderr += d.toString();
      if (process.env['CHECK_GUIDE_VERBOSE'] === '1') process.stderr.write(d);
    });
    const code = await new Promise<number | null>((resolve) => child.on('close', resolve));
    clearTimeout(timer);
    const serverLog = existsSync(join(work, 'serve.log'))
      ? readFileSync(join(work, 'serve.log'), 'utf8')
      : '';
    if (code !== 0) {
      console.error(
        `check:guide: FAILED (exit ${code})\n--- stdout\n${stdout}\n--- stderr\n${stderr}\n--- server log\n${serverLog}`,
      );
      return 1;
    }
    // Keys and tokens are read from the environment or captured, and must not be echoed anywhere.
    const secrets = new Set(
      existsSync(join(work, 'secrets.txt'))
        ? readFileSync(join(work, 'secrets.txt'), 'utf8')
            .split('\n')
            .filter((l) => l.length >= 8)
        : [],
    );
    const everything = `${stdout}\n${stderr}\n${serverLog}`;
    for (const secret of secrets)
      if (everything.includes(secret)) {
        console.error('check:guide: FAILED: a key or token appeared in a command output or the server log');
        return 1;
      }
    // Whatever the variables were called, no master key or token shape may appear either.
    if (/\bmb[ad]_[A-Za-z0-9_-]{30,}/.test(everything) || /\bv\d+:[A-Za-z0-9_-]{40,}/.test(everything)) {
      console.error(
        'check:guide: FAILED: a token or master key shape appeared in a command output or the server log',
      );
      return 1;
    }
    if (!secrets.has(FAKE_OPERATOR_KEY)) {
      console.error(
        'check:guide: FAILED: the secret scan did not see the Mirakl key (the check itself is broken)',
      );
      return 1;
    }
    console.log(`check:guide: OK (${blocks.length} blocks of docs/guide/self-hosting.md ran)`);
    return 0;
  } finally {
    await upstream.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exitCode = await main();
