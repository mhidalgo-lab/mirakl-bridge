// SPDX-License-Identifier: Apache-2.0
// The image builds with a hash-pinned pnpm from docker/pnpm: it has to be the one the repository declares.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const json = (path: string) => JSON.parse(readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8'));

describe('docker/pnpm', () => {
  const declared = String(json('package.json').packageManager)
    .replace(/^pnpm@/, '')
    .split('+')[0];

  it('pins the version of "packageManager", in the manifest and in the lockfile', () => {
    expect(json('docker/pnpm/package.json').dependencies.pnpm).toBe(declared);
    expect(json('docker/pnpm/package-lock.json').packages['node_modules/pnpm'].version).toBe(declared);
  });

  it('has a hash for every package of the lockfile', () => {
    const { packages } = json('docker/pnpm/package-lock.json');
    for (const [path, entry] of Object.entries<{ integrity?: string }>(packages))
      if (path !== '') expect(entry.integrity, path).toMatch(/^sha512-/);
  });
});
