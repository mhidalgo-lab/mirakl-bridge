// SPDX-License-Identifier: Apache-2.0
// Release helpers (docs/dev/releasing.md).
//   sync-version [--check]  write (or check) the published version everywhere it is repeated
//   plan                    print, as GitHub step outputs, what the release workflow should do now:
//                           mode=version (pending changesets) | publish (the version is missing from npm, the
//                           GitHub Releases or the MCP Registry) | none; version=<x.y.z>. A released version whose
//                           shipped dependencies or Docker runtime image changed since its tag is mode=version too
//                           (Renovate merges them without a changeset)
//   dependency-changeset    (version job) write .changeset/dependency-updates.md listing those changes since
//                           v<version>, for `pnpm version-packages` to consume (needs GITHUB_REPOSITORY and GH_TOKEN)
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { agentPluginMcpJson, PLUGIN_PATH, pluginMcpJson } from '../apps/cli/src/plugin-mcp.ts';

const root = new URL('../', import.meta.url);
const read = (path: string): string => readFileSync(new URL(path, root), 'utf8');
const cliPackage = JSON.parse(read('apps/cli/package.json')) as { name: string; version: string };
const version = cliPackage.version;
const serverJson = JSON.parse(read('server.json')) as { name: string; description: string };
/** The MCP Registry name of this server. A constant (server.json must agree), so no file text reaches a request URL. */
const SERVER_NAME = 'io.github.mhidalgo-lab/mirakl-bridge';
if (serverJson.name !== SERVER_NAME) {
  throw new Error(
    `server.json names "${serverJson.name}", release.ts expects "${SERVER_NAME}"; make them agree.`,
  );
}
const REGISTRY_URL = 'https://registry.modelcontextprotocol.io';
/** The MCP Registry refuses longer descriptions (HTTP 422). */
const REGISTRY_DESCRIPTION_MAX = 100;

/** Every file that repeats the version, with the content it must have. */
function expectedFiles(): Map<string, string> {
  const files = new Map<string, string>();
  files.set(
    'packages/core/src/version.ts',
    read('packages/core/src/version.ts').replace(
      /export const VERSION = '[^']*';/,
      `export const VERSION = '${version}';`,
    ),
  );
  const json = (path: string, update: (doc: Record<string, unknown>) => void) => {
    const doc = JSON.parse(read(path)) as Record<string, unknown>;
    update(doc);
    files.set(path, `${JSON.stringify(doc, null, 2)}\n`);
  };
  json('server.json', (d) => {
    d['version'] = version;
    for (const p of (d['packages'] ?? []) as Array<Record<string, unknown>>) p['version'] = version;
  });
  json('plugin.json', (d) => {
    d['version'] = version;
  });
  json(`${PLUGIN_PATH}/.claude-plugin/plugin.json`, (d) => {
    d['version'] = version;
  });
  files.set(`${PLUGIN_PATH}/.mcp.json`, pluginMcpJson(version));
  files.set('mcp.json', agentPluginMcpJson(version));
  return files;
}

function syncVersion(check: boolean): number {
  const stale: string[] = [];
  for (const [path, content] of expectedFiles()) {
    let current = '';
    try {
      current = read(path);
    } catch {
      // missing counts as stale
    }
    if (current === content) continue;
    stale.push(path);
    if (!check) writeFileSync(new URL(path, root), content);
  }
  if (serverJson.description.length > REGISTRY_DESCRIPTION_MAX) {
    console.error(
      `server.json description has ${serverJson.description.length} characters; the MCP Registry accepts at most ${REGISTRY_DESCRIPTION_MAX}.`,
    );
    return 1;
  }
  if (check && stale.length > 0) {
    console.error(
      `Version ${version} is not synced in: ${stale.join(', ')}. Run: node scripts/release.ts sync-version`,
    );
    return 1;
  }
  if (!check)
    console.log(stale.length ? `Synced ${version} into ${stale.join(', ')}` : `Already at ${version}`);
  return 0;
}

/** Whether a command succeeds (for `npm view` and `gh release view`). */
function succeeds(command: string, args: string[]): boolean {
  try {
    execFileSync(command, args, { stdio: 'pipe' });
    return true;
  } catch {
    return false;
  }
}

/** Whether the MCP Registry lists this version. Unknown (network trouble) counts as not listed: listing is retried. */
async function inRegistry(): Promise<boolean> {
  try {
    const res = await fetch(`${REGISTRY_URL}/v0/servers/${encodeURIComponent(SERVER_NAME)}/versions`);
    if (!res.ok) return false;
    const body = (await res.json()) as { servers?: Array<{ server?: { version?: string } }> };
    return (body.servers ?? []).some((s) => s.server?.version === version);
  } catch {
    return false;
  }
}

// --- Runtime dependency updates without a changeset --------------------------------------------------------------

/** The parts of a `package.json` that decide what the published package ships. */
export interface Manifest {
  name?: unknown;
  dependencies?: unknown;
  devDependencies?: unknown;
}

export const CLI_DIR = 'apps/cli';
/** The Dockerfile of the released image; its last `FROM` is the runtime base image (pinned by digest). */
export const DOCKERFILE = 'docker/Dockerfile';
/** Where `dependency-changeset` writes; `changeset version` consumes it in the same run. */
export const DEPENDENCY_CHANGESET = '.changeset/dependency-updates.md';

const NPM_NAME_RE = /^(?:@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*$/;
/** An exact or range specifier as written in a manifest: no spaces, quotes, backticks or markup. */
const DEP_SPEC_RE = /^[0-9A-Za-z.+~^<>=*|-]{1,64}$/;
const IMAGE_REF_RE = /^[a-z0-9][a-z0-9./:_-]{0,199}(?:@sha256:[0-9a-f]{64})?$/;
const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

function fail(message: string): never {
  throw new Error(message);
}

function stringRecord(value: unknown): Record<string, string> {
  if (value === undefined) return {};
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    fail('dependencies is not an object');
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(value)) {
    if (typeof v !== 'string') fail(`dependency ${k} has no string specifier`);
    out[k] = v;
  }
  return out;
}

/**
 * The directories whose third-party `dependencies` the published package ships: the CLI and every workspace package it
 * bundles. The CLI bundles its `workspace:` dependencies whether they are listed as dependencies or devDependencies
 * (tsdown aliases them to source); a bundled package brings its own `workspace:` dependencies, transitively.
 * `manifests` maps a workspace directory (`packages/core`) to its manifest.
 */
export function shippedDirs(manifests: ReadonlyMap<string, Manifest>): string[] {
  const dirByName = new Map<string, string>();
  for (const [dir, m] of manifests) if (typeof m.name === 'string') dirByName.set(m.name, dir);
  const out: string[] = [];
  const queue = [CLI_DIR];
  while (queue.length > 0) {
    const dir = queue.shift() as string;
    if (out.includes(dir)) continue;
    const m = manifests.get(dir);
    if (m === undefined) fail(`no package.json in ${dir}`);
    out.push(dir);
    const deps = {
      ...(dir === CLI_DIR ? stringRecord(m.devDependencies) : {}),
      ...stringRecord(m.dependencies),
    };
    for (const [name, spec] of Object.entries(deps)) {
      if (!spec.startsWith('workspace:')) continue;
      const next = dirByName.get(name);
      if (next === undefined) fail(`${dir} depends on ${name}, which is not in the workspace`);
      queue.push(next);
    }
  }
  return out;
}

/** A third-party dependency the package ships; `bundled` when it is inside the package rather than installed by npm. */
export interface ShippedDependency {
  spec: string;
  bundled: boolean;
}

/**
 * `name → spec` of the third-party dependencies of `dirs` (from {@link shippedDirs}). The CLI's own dependencies are
 * installed by npm next to it; the others are bundled. A name pinned at different specs keeps them all, sorted.
 */
export function shippedDependencies(
  manifests: ReadonlyMap<string, Manifest>,
  dirs: readonly string[],
): Map<string, ShippedDependency> {
  const external = new Set(Object.keys(stringRecord(manifests.get(CLI_DIR)?.dependencies)));
  const specs = new Map<string, Set<string>>();
  for (const dir of dirs) {
    for (const [name, spec] of Object.entries(stringRecord(manifests.get(dir)?.dependencies))) {
      if (spec.startsWith('workspace:')) continue;
      if (!NPM_NAME_RE.test(name))
        fail(`${dir}/package.json: unexpected dependency name ${JSON.stringify(name)}`);
      if (!DEP_SPEC_RE.test(spec))
        fail(`${dir}/package.json: unexpected specifier ${JSON.stringify(spec)} of ${name}`);
      const set = specs.get(name) ?? new Set<string>();
      set.add(spec);
      specs.set(name, set);
    }
  }
  const out = new Map<string, ShippedDependency>();
  for (const name of [...specs.keys()].sort()) {
    out.set(name, {
      spec: [...(specs.get(name) as Set<string>)].sort().join(', '),
      bundled: !external.has(name),
    });
  }
  return out;
}

/**
 * The runtime base image of the Docker image: the image of the Dockerfile's last `FROM` (the final stage), or
 * `undefined` when there is none.
 */
export function runtimeImage(dockerfile: string | undefined): string | undefined {
  const froms = [
    ...(dockerfile ?? '').matchAll(/^FROM\s+(?:--platform=\S+\s+)?(\S+)(?:\s+AS\s+\S+)?\s*$/gim),
  ];
  const last = froms.at(-1)?.[1];
  if (last === undefined) return undefined;
  if (!IMAGE_REF_RE.test(last)) fail(`${DOCKERFILE}: unexpected runtime image ${JSON.stringify(last)}`);
  return last;
}

/** One line of the release notes: a dependency added, removed or moved, or the runtime base image. */
export interface DependencyChange {
  name: string;
  from: string | undefined;
  to: string | undefined;
  bundled: boolean;
  image?: true;
}

/** What changed between the shipped dependencies (and runtime image) of the release tag and of the checkout. */
export function dependencyChanges(
  before: ReadonlyMap<string, ShippedDependency>,
  after: ReadonlyMap<string, ShippedDependency>,
  imageBefore?: string,
  imageAfter?: string,
): DependencyChange[] {
  const out: DependencyChange[] = [];
  for (const name of [...new Set([...before.keys(), ...after.keys()])].sort()) {
    const from = before.get(name);
    const to = after.get(name);
    if (from?.spec === to?.spec) continue;
    out.push({ name, from: from?.spec, to: to?.spec, bundled: (to ?? from)?.bundled ?? false });
  }
  if (imageBefore !== imageAfter && imageAfter !== undefined)
    out.push({
      name: 'Docker runtime base image',
      from: imageBefore,
      to: imageAfter,
      bundled: false,
      image: true,
    });
  return out;
}

function imageLabel(ref: string): string {
  const [name, digest] = ref.split('@sha256:');
  return digest === undefined ? `\`${name}\`` : `\`${name}\` (\`sha256:${digest.slice(0, 12)}\`)`;
}

function changeLine(c: DependencyChange): string {
  if (c.image === true)
    return c.from === undefined
      ? `- Docker image: built on ${imageLabel(c.to as string)}`
      : `- Docker image: built on ${imageLabel(c.to as string)}, was ${imageLabel(c.from)}`;
  const where = c.bundled ? ' (bundled)' : '';
  if (c.from === undefined) return `- \`${c.name}\` ${c.to}${where}: new`;
  if (c.to === undefined) return `- \`${c.name}\`${where}: removed (was ${c.from})`;
  return `- \`${c.name}\` ${c.from} → ${c.to}${where}`;
}

/** The changeset `dependency-changeset` writes: a patch of the CLI package listing every change since `version`. */
export function dependencyChangesetText(
  packageName: string,
  version: string,
  changes: readonly DependencyChange[],
): string | undefined {
  if (changes.length === 0) return undefined;
  if (!SEMVER_RE.test(version)) fail(`Not a SemVer version: ${version}`);
  return [
    '---',
    `'${packageName}': patch`,
    '---',
    '',
    `Dependency updates since ${version}:`,
    '',
    ...changes.map(changeLine),
    '',
  ].join('\n');
}

/** A file of the repository at `ref` through the contents API, or `undefined` when it does not exist there. */
export function readAtRef(
  repo: string,
  path: string,
  ref: string,
  fetchJson: (path: string) => unknown,
): string | undefined {
  const res = fetchJson(`repos/${repo}/contents/${path}?ref=${encodeURIComponent(ref)}`) as
    | { type?: unknown; encoding?: unknown; content?: unknown }
    | undefined;
  if (res === undefined) return undefined;
  if (res.type !== 'file' || res.encoding !== 'base64' || typeof res.content !== 'string')
    fail(`unexpected contents API answer for ${path} at ${ref}`);
  return Buffer.from(res.content, 'base64').toString('utf8');
}

/** `gh api <path>` as JSON; `undefined` for a 404 (no such file or tag); any other failure throws. */
function ghApi(path: string): unknown {
  try {
    return JSON.parse(
      execFileSync('gh', ['api', path], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }),
    );
  } catch (error) {
    const stderr = String((error as { stderr?: unknown }).stderr ?? '');
    if (/HTTP 404/.test(stderr)) return undefined;
    fail(`gh api ${path.split('?')[0]} failed`);
  }
}

/** The workspace manifests of a checkout, by directory (`apps/cli`, `packages/core`, …). */
export function workspaceManifests(dir: string): Map<string, Manifest> {
  const out = new Map<string, Manifest>();
  for (const parent of ['apps', 'packages']) {
    for (const d of readdirSync(`${dir}/${parent}`)) {
      const file = `${dir}/${parent}/${d}/package.json`;
      if (existsSync(file)) out.set(`${parent}/${d}`, JSON.parse(readFileSync(file, 'utf8')) as Manifest);
    }
  }
  return out;
}

/**
 * What the published package ships differently from the release tag `v<version>`: the same directories (those the
 * checkout bundles), read at the tag through the contents API. Without the CLI manifest at the tag (no such tag) there
 * is no baseline and nothing to report; another directory missing at the tag counts as empty.
 */
export function changesSinceRelease(
  dir: string,
  repo: string,
  release: string,
  fetchJson: (path: string) => unknown,
): DependencyChange[] {
  const tag = `v${release}`;
  const now = workspaceManifests(dir);
  const dirs = shippedDirs(now);
  const then = new Map<string, Manifest>();
  for (const d of dirs) {
    const text = readAtRef(repo, `${d}/package.json`, tag, fetchJson);
    if (text !== undefined) then.set(d, JSON.parse(text) as Manifest);
    else if (d === CLI_DIR) return [];
  }
  const dockerfile = `${dir}/${DOCKERFILE}`;
  return dependencyChanges(
    shippedDependencies(
      then,
      dirs.filter((d) => then.has(d)),
    ),
    shippedDependencies(now, dirs),
    runtimeImage(readAtRef(repo, DOCKERFILE, tag, fetchJson)),
    runtimeImage(existsSync(dockerfile) ? readFileSync(dockerfile, 'utf8') : undefined),
  );
}

function githubRepository(): string {
  const repo = process.env['GITHUB_REPOSITORY'] ?? '';
  if (!REPO_RE.test(repo)) fail('GITHUB_REPOSITORY is not set to owner/name');
  return repo;
}

const rootDir = fileURLToPath(root).replace(/\/$/, '');

function dependencyChangeset(): number {
  let text: string | undefined;
  try {
    text = dependencyChangesetText(
      cliPackage.name,
      version,
      changesSinceRelease(rootDir, githubRepository(), version, ghApi),
    );
  } catch (error) {
    console.error(`dependency-changeset: ${(error as Error).message}`);
    return 1;
  }
  if (text === undefined) {
    console.error(`no shipped dependency changed since v${version}`);
    return 0;
  }
  writeFileSync(new URL(DEPENDENCY_CHANGESET, root), text);
  console.error(`wrote ${DEPENDENCY_CHANGESET}`);
  return 0;
}

async function plan(): Promise<number> {
  const pending = execFileSync('git', ['ls-files', '.changeset/*.md'], { cwd: root, encoding: 'utf8' })
    .split('\n')
    .filter((f) => f !== '' && !f.endsWith('README.md'));
  if (pending.length > 0) {
    console.log(`mode=version\nversion=${version}`);
    return 0;
  }
  if (version === '0.0.0') {
    console.log(`mode=none\nversion=${version}`);
    return 0;
  }
  // A release is done when it is on npm, has a GitHub Release and is listed in the MCP Registry. Each publish step
  // skips what is already there, so a run after a partial release (npm approval pending, a registry refusal) finishes
  // it instead of doing nothing.
  const missing = [
    ...(succeeds('npm', ['view', `${cliPackage.name}@${version}`, 'version']) ? [] : ['npm']),
    ...(succeeds('gh', ['release', 'view', `v${version}`]) ? [] : ['GitHub Release']),
    ...((await inRegistry()) ? [] : ['MCP Registry']),
  ];
  if (missing.length > 0) {
    console.error(`${version} is missing from: ${missing.join(', ')}`);
    console.log(`mode=publish\nversion=${version}`);
    return 0;
  }
  // Released everywhere. Renovate merges runtime dependency updates without a changeset: open the version PR for them.
  let changes: DependencyChange[];
  try {
    changes = changesSinceRelease(rootDir, githubRepository(), version, ghApi);
  } catch (error) {
    console.error(`release plan: ${(error as Error).message}`);
    return 1;
  }
  if (changes.length > 0)
    console.error(
      `::notice::${changes.length} shipped dependency change(s) since v${version}: ${changes.map((c) => c.name).join(', ')}; opening the version PR`,
    );
  console.log(`mode=${changes.length > 0 ? 'version' : 'none'}\nversion=${version}`);
  return 0;
}

// Run only as a script: tests import the helpers above.
if (process.argv[1] !== undefined && fileURLToPath(import.meta.url) === process.argv[1]) {
  const [command, flag] = process.argv.slice(2);
  if (command === 'sync-version') process.exitCode = syncVersion(flag === '--check');
  else if (command === 'plan') process.exitCode = await plan();
  else if (command === 'dependency-changeset') process.exitCode = dependencyChangeset();
  else {
    console.error('Usage: node scripts/release.ts sync-version [--check] | plan | dependency-changeset');
    process.exitCode = 2;
  }
}
