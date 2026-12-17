// SPDX-License-Identifier: Apache-2.0
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  CLI_DIR,
  changesSinceRelease,
  DOCKERFILE,
  dependencyChanges,
  dependencyChangesetText,
  type Manifest,
  readAtRef,
  runtimeImage,
  type ShippedDependency,
  shippedDependencies,
  shippedDirs,
  workspaceManifests,
} from '../release.ts';

const ROOT = fileURLToPath(new URL('../../', import.meta.url)).replace(/\/$/, '');
const DIGEST_A = 'a'.repeat(64);
const DIGEST_B = 'b'.repeat(64);

const manifests = (entries: Record<string, Manifest>): Map<string, Manifest> =>
  new Map(Object.entries(entries));

const WORKSPACE = manifests({
  'apps/cli': {
    name: 'mirakl-bridge',
    dependencies: { hono: '4.13.24', yaml: '2.9.1' },
    devDependencies: { '@mb/core': 'workspace:*', vitest: '4.0.0' },
  },
  'apps/worker': { name: '@mb/worker', dependencies: { wrangler: '4.0.0', '@mb/core': 'workspace:*' } },
  'packages/core': { name: '@mb/core', dependencies: { '@mb/auth': 'workspace:*', zod: '4.6.7' } },
  'packages/auth': { name: '@mb/auth', dependencies: { jose: '6.2.19', hono: '4.13.24' } },
  'packages/unused': { name: '@mb/unused', dependencies: { lodash: '4.0.0' } },
});

const dep = (spec: string, bundled = false): ShippedDependency => ({ spec, bundled });

describe('shipped dependencies', () => {
  it('follows the CLI and the workspace packages it bundles, transitively, and nothing else', () => {
    expect(shippedDirs(WORKSPACE)).toEqual(['apps/cli', 'packages/core', 'packages/auth']);
  });

  it('refuses a workspace dependency that is not in the workspace', () => {
    const broken = manifests({ 'apps/cli': { name: 'x', dependencies: { '@mb/gone': 'workspace:*' } } });
    expect(() => shippedDirs(broken)).toThrow(/not in the workspace/);
  });

  it('marks the CLI dependencies as installed by npm and the rest as bundled; dev tooling does not count', () => {
    const deps = shippedDependencies(WORKSPACE, shippedDirs(WORKSPACE));
    expect([...deps.entries()]).toEqual([
      ['hono', dep('4.13.24')],
      ['jose', dep('6.2.19', true)],
      ['yaml', dep('2.9.1')],
      ['zod', dep('4.6.7', true)],
    ]);
  });

  it('keeps every spec of a name pinned differently in two packages', () => {
    const split = manifests({
      'apps/cli': { name: 'cli', dependencies: { hono: '4.13.27' }, devDependencies: { p: 'workspace:*' } },
      'packages/p': { name: 'p', dependencies: { hono: '4.13.24' } },
    });
    expect(shippedDependencies(split, shippedDirs(split)).get('hono')).toEqual(dep('4.13.24, 4.13.27'));
  });

  it('refuses names and specifiers that could carry markup into the release notes', () => {
    const bad = (deps: Record<string, string>) =>
      shippedDependencies(manifests({ 'apps/cli': { name: 'cli', dependencies: deps } }), [CLI_DIR]);
    expect(() => bad({ 'x`y': '1.0.0' })).toThrow(/unexpected dependency name/);
    expect(() => bad({ x: '1.0.0 [click](https://evil.example)' })).toThrow(/unexpected specifier/);
    expect(() => bad({ x: '`1`' })).toThrow(/unexpected specifier/);
  });

  it('reads the real workspace: the CLI bundles the packages but never the Worker', () => {
    const dirs = shippedDirs(workspaceManifests(ROOT));
    expect(dirs[0]).toBe(CLI_DIR);
    expect(dirs).toContain('packages/core');
    expect(dirs).toContain('packages/http-app');
    expect(dirs).not.toContain('apps/worker');
  });
});

describe('runtime image', () => {
  it('is the image of the last FROM, pinned by digest', () => {
    const dockerfile = `FROM node:24-slim@sha256:${DIGEST_A} AS build\nRUN true\nFROM gcr.io/distroless/nodejs24-debian13:nonroot@sha256:${DIGEST_B}\n`;
    expect(runtimeImage(dockerfile)).toBe(`gcr.io/distroless/nodejs24-debian13:nonroot@sha256:${DIGEST_B}`);
    expect(runtimeImage(undefined)).toBeUndefined();
    expect(runtimeImage('RUN true\n')).toBeUndefined();
  });

  it('reads the real Dockerfile', () => {
    expect(runtimeImage(readFileSync(`${ROOT}/${DOCKERFILE}`, 'utf8'))).toMatch(
      /^gcr\.io\/distroless\/.+@sha256:/,
    );
  });

  it('refuses an unexpected reference', () => {
    expect(() => runtimeImage('FROM `evil`\n')).toThrow(/unexpected runtime image/);
  });
});

describe('dependency changes and the changeset', () => {
  const before = new Map([
    ['hono', dep('4.13.24')],
    ['jose', dep('6.2.19', true)],
    ['old', dep('1.0.0', true)],
  ]);
  const after = new Map([
    ['hono', dep('4.13.27')],
    ['jose', dep('6.2.19', true)],
    ['fresh', dep('2.0.0')],
  ]);
  const imageA = `gcr.io/distroless/nodejs24-debian13:nonroot@sha256:${DIGEST_A}`;
  const imageB = `gcr.io/distroless/nodejs24-debian13:nonroot@sha256:${DIGEST_B}`;

  it('lists additions, removals, moves and the image; an unchanged spec is not a change', () => {
    const changes = dependencyChanges(before, after, imageA, imageB);
    expect(changes.map((c) => [c.name, c.from, c.to])).toEqual([
      ['fresh', undefined, '2.0.0'],
      ['hono', '4.13.24', '4.13.27'],
      ['old', '1.0.0', undefined],
      ['Docker runtime base image', imageA, imageB],
    ]);
    expect(dependencyChanges(before, before, imageA, imageA)).toEqual([]);
  });

  it('writes a patch changeset of the CLI package, one line per change', () => {
    const text = dependencyChangesetText(
      'mirakl-bridge',
      '0.5.0',
      dependencyChanges(before, after, imageA, imageB),
    );
    expect(text).toBe(
      [
        '---',
        "'mirakl-bridge': patch",
        '---',
        '',
        'Dependency updates since 0.5.0:',
        '',
        '- `fresh` 2.0.0: new',
        '- `hono` 4.13.24 → 4.13.27',
        '- `old` (bundled): removed (was 1.0.0)',
        `- Docker image: built on \`gcr.io/distroless/nodejs24-debian13:nonroot\` (\`sha256:${DIGEST_B.slice(0, 12)}\`), was \`gcr.io/distroless/nodejs24-debian13:nonroot\` (\`sha256:${DIGEST_A.slice(0, 12)}\`)`,
        '',
      ].join('\n'),
    );
    expect(dependencyChangesetText('mirakl-bridge', '0.5.0', [])).toBeUndefined();
    expect(() => dependencyChangesetText('mirakl-bridge', 'v0.5', dependencyChanges(before, after))).toThrow(
      /SemVer/,
    );
  });
});

describe('reading the release tag', () => {
  const contents = (text: string) => ({
    type: 'file',
    encoding: 'base64',
    content: Buffer.from(text).toString('base64'),
  });

  it('decodes a file, answers undefined for a missing one and refuses anything else', () => {
    const calls: string[] = [];
    const fetchJson = (path: string): unknown => {
      calls.push(path);
      if (path.includes('missing')) return undefined;
      if (path.includes('dir')) return [{ type: 'file' }];
      return contents('hello');
    };
    expect(readAtRef('o/r', 'a.txt', 'v1.0.0', fetchJson)).toBe('hello');
    expect(calls[0]).toBe('repos/o/r/contents/a.txt?ref=v1.0.0');
    expect(readAtRef('o/r', 'missing', 'v1.0.0', fetchJson)).toBeUndefined();
    expect(() => readAtRef('o/r', 'dir', 'v1.0.0', fetchJson)).toThrow(/unexpected contents API answer/);
  });

  it('compares the checkout with the files of the tag (here: the checkout itself, so nothing changed)', () => {
    const fetchJson = (path: string): unknown => {
      const file = /contents\/(.+)\?ref=/.exec(path)?.[1] as string;
      try {
        return contents(readFileSync(`${ROOT}/${file}`, 'utf8'));
      } catch {
        return undefined;
      }
    };
    const version = JSON.parse(readFileSync(`${ROOT}/apps/cli/package.json`, 'utf8')).version as string;
    expect(changesSinceRelease(ROOT, 'o/r', version, fetchJson)).toEqual([]);
  });

  it('reports what differs from the tag, and nothing when the tag does not exist', () => {
    const cli = JSON.parse(readFileSync(`${ROOT}/apps/cli/package.json`, 'utf8')) as {
      dependencies: Record<string, string>;
    };
    const older = { ...cli, dependencies: { ...cli.dependencies, hono: '0.0.1' } };
    const fetchJson = (path: string): unknown => {
      const file = /contents\/(.+)\?ref=/.exec(path)?.[1] as string;
      if (file === 'apps/cli/package.json') return contents(JSON.stringify(older));
      return contents(readFileSync(`${ROOT}/${file}`, 'utf8'));
    };
    const now = workspaceManifests(ROOT);
    const nowHono = shippedDependencies(now, shippedDirs(now)).get('hono')?.spec as string;
    const thenHono = [...new Set(['0.0.1', ...nowHono.split(', ')])].sort().join(', ');
    const changes = changesSinceRelease(ROOT, 'o/r', '0.5.0', fetchJson);
    expect(changes).toEqual([{ name: 'hono', from: thenHono, to: nowHono, bundled: false }]);
    expect(changesSinceRelease(ROOT, 'o/r', '0.5.0', () => undefined)).toEqual([]);
  });
});

describe('release workflow', () => {
  const workflow = readFileSync(`${ROOT}/.github/workflows/release.yml`, 'utf8');

  it('writes the dependency changeset in the version job, before version-packages consumes it', () => {
    const step = workflow.indexOf('node scripts/release.ts dependency-changeset');
    const version = workflow.indexOf('script: pnpm version-packages');
    expect(step).toBeGreaterThan(workflow.indexOf('name: Version PR'));
    expect(step).toBeLessThan(version);
  });

  it('runs the plan with pipefail, so a failing plan fails the step', () => {
    const plan = workflow.slice(
      workflow.indexOf('- id: plan'),
      workflow.indexOf('version:\n    name: Version PR'),
    );
    expect(plan).toContain('shell: bash');
  });

  it('the CLI usage names the new command', () => {
    let out = '';
    try {
      execFileSync('node', [`${ROOT}/scripts/release.ts`], { stdio: 'pipe' });
    } catch (error) {
      out = String((error as { stderr?: unknown }).stderr);
    }
    expect(out).toContain('dependency-changeset');
  });
});
