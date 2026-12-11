// SPDX-License-Identifier: Apache-2.0
// Release helpers (docs/dev/releasing.md).
//   sync-version [--check]  write (or check) the published version everywhere it is repeated
//   plan                    print, as GitHub step outputs, what the release workflow should do now:
//                           mode=version (pending changesets) | publish (the version is missing from npm, the
//                           GitHub Releases or the MCP Registry) | none; version=<x.y.z>
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { agentPluginMcpJson, PLUGIN_PATH, pluginMcpJson } from '../apps/cli/src/plugin-mcp.ts';

const root = new URL('../', import.meta.url);
const read = (path: string): string => readFileSync(new URL(path, root), 'utf8');
const cliPackage = JSON.parse(read('apps/cli/package.json')) as { name: string; version: string };
const version = cliPackage.version;
const serverJson = JSON.parse(read('server.json')) as { name: string; description: string };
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
    const res = await fetch(`${REGISTRY_URL}/v0/servers/${encodeURIComponent(serverJson.name)}/versions`);
    if (!res.ok) return false;
    const body = (await res.json()) as { servers?: Array<{ server?: { version?: string } }> };
    return (body.servers ?? []).some((s) => s.server?.version === version);
  } catch {
    return false;
  }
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
  if (missing.length > 0) console.error(`${version} is missing from: ${missing.join(', ')}`);
  console.log(`mode=${missing.length > 0 ? 'publish' : 'none'}\nversion=${version}`);
  return 0;
}

const [command, flag] = process.argv.slice(2);
if (command === 'sync-version') process.exitCode = syncVersion(flag === '--check');
else if (command === 'plan') process.exitCode = await plan();
else {
  console.error('Usage: node scripts/release.ts sync-version [--check] | plan');
  process.exitCode = 2;
}
