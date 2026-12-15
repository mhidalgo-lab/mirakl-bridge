// SPDX-License-Identifier: Apache-2.0
// Runs the repository's own wrangler (a devDependency of apps/worker) without a shell, so it works the same on
// Linux, macOS and Windows: Node starts wrangler's JavaScript entry file directly. Everything that talks to Cloudflare
// goes through the `WranglerRunner` interface, so tests substitute a fake and never reach the network.
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export interface WranglerResult {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

export interface WranglerRunner {
  /** Runs `wrangler <args>` in `cwd`. `stdin`, when given, is written to the process and closed: the only way a secret
   * reaches wrangler (never an argument, which any process on the machine can read). */
  run(
    args: readonly string[],
    options?: { readonly stdin?: string; readonly cwd?: string },
  ): Promise<WranglerResult>;
}

const WORKER_DIR = fileURLToPath(new URL('../../apps/worker/', import.meta.url));

/** The path of wrangler's JavaScript entry, resolved from apps/worker. */
export function wranglerEntry(): string {
  const require = createRequire(join(WORKER_DIR, 'package.json'));
  const pkgPath = require.resolve('wrangler/package.json');
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf8')) as { bin?: Record<string, string> | string };
  const bin = typeof pkg.bin === 'string' ? pkg.bin : pkg.bin?.['wrangler'];
  if (bin === undefined)
    throw new Error('The installed wrangler has no "wrangler" binary. Run pnpm install.');
  return join(dirname(pkgPath), bin);
}

export function localWrangler(): WranglerRunner {
  const entry = wranglerEntry();
  return {
    run(args, options = {}) {
      return new Promise((resolve, reject) => {
        const child = spawn(process.execPath, [entry, ...args], {
          cwd: options.cwd ?? WORKER_DIR,
          stdio: ['pipe', 'pipe', 'pipe'],
          windowsHide: true,
        });
        const out: Buffer[] = [];
        const err: Buffer[] = [];
        child.stdout.on('data', (d: Buffer) => out.push(d));
        child.stderr.on('data', (d: Buffer) => err.push(d));
        child.on('error', reject);
        child.on('close', (code) =>
          resolve({
            code: code ?? 1,
            stdout: Buffer.concat(out).toString('utf8'),
            stderr: Buffer.concat(err).toString('utf8'),
          }),
        );
        child.stdin.on('error', () => undefined);
        child.stdin.end(options.stdin ?? '');
      });
    },
  };
}
