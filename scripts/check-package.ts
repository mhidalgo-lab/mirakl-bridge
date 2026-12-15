// SPDX-License-Identifier: Apache-2.0
// Packs the CLI, installs the tarball into a scratch directory and runs it: proves the published package works on
// its own (bundled core, declared dependencies, bin entry, NOTICE).
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ROOT } from './files.ts';

const cli = join(ROOT, 'apps', 'cli');
const work = mkdtempSync(join(tmpdir(), 'mb-package-'));
try {
  execFileSync('pnpm', ['pack', '--pack-destination', work], { cwd: cli, stdio: 'inherit' });
  const tarball = readdirSync(work).find((f) => f.endsWith('.tgz'));
  if (!tarball) throw new Error('pnpm pack produced no tarball');
  const listing = execFileSync('tar', ['-tzf', join(work, tarball)], { encoding: 'utf8' });
  for (const required of ['package/dist/index.mjs', 'package/NOTICE', 'package/package.json']) {
    if (!listing.includes(required)) throw new Error(`tarball is missing ${required}`);
  }
  if (/package\/src\//.test(listing)) throw new Error('tarball contains sources');
  const app = join(work, 'app');
  execFileSync('mkdir', ['-p', app]);
  writeFileSync(join(app, 'package.json'), '{"name":"mb-check","private":true}');
  execFileSync('npm', ['install', '--no-audit', '--no-fund', '--ignore-scripts', join(work, tarball)], {
    cwd: app,
    stdio: 'inherit',
  });
  const bin = join(app, 'node_modules', '.bin', 'mirakl-bridge');
  const version = execFileSync(bin, ['version'], { encoding: 'utf8' }).trim();
  const help = execFileSync(bin, ['help'], { encoding: 'utf8' });
  if (!help.includes('not affiliated with Mirakl')) throw new Error('help text lost the disclaimer');
  // The team-server commands bundle storage, auth and the HTTP app: a key is generated, and serve fails closed.
  const key = execFileSync(bin, ['admin', 'key', 'generate'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  }).trim();
  if (!/^v1:[A-Za-z0-9_-]{43}$/.test(key)) throw new Error('admin key generate printed an unexpected value');
  const serve = spawnSync(bin, ['serve'], { encoding: 'utf8', env: { PATH: process.env['PATH'] ?? '' } });
  if (serve.status !== 1 || !/MB_DATABASE is not set/.test(serve.stderr))
    throw new Error(`serve without settings must fail closed (exit ${serve.status}): ${serve.stderr}`);
  console.log(`check-package: OK (mirakl-bridge ${version})`);
} finally {
  rmSync(work, { recursive: true, force: true });
}
