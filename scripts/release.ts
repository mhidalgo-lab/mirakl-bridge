// SPDX-License-Identifier: Apache-2.0
// Release helper (docs/dev/releasing.md); the release itself is the shared workflow of mhidalgo-lab/bridge-release.
//   sync-version [--check]  write (or check) the published version everywhere it is repeated
import { readFileSync, writeFileSync } from 'node:fs';
import { agentPluginMcpJson, PLUGIN_PATH, pluginMcpJson } from '../apps/cli/src/plugin-mcp.ts';

const root = new URL('../', import.meta.url);
const read = (path: string): string => readFileSync(new URL(path, root), 'utf8');
const cliPackage = JSON.parse(read('apps/cli/package.json')) as { name: string; version: string };
const version = cliPackage.version;
const serverJson = JSON.parse(read('server.json')) as { name: string; description: string };
/** The MCP Registry name of this server; server.json must agree. */
const SERVER_NAME = 'io.github.mhidalgo-lab/mirakl-bridge';
if (serverJson.name !== SERVER_NAME) {
  throw new Error(
    `server.json names "${serverJson.name}", release.ts expects "${SERVER_NAME}"; make them agree.`,
  );
}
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
  files.set(`${PLUGIN_PATH}/.mcp.json`, pluginMcpJson());
  const launcher = `${PLUGIN_PATH}/launch.mjs`;
  files.set(launcher, read(launcher).replace(/mirakl-bridge@[^']*/, `mirakl-bridge@${version}`));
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

const [command, flag] = process.argv.slice(2);
if (command === 'sync-version') process.exitCode = syncVersion(flag === '--check');
else {
  console.error('Usage: node scripts/release.ts sync-version [--check]');
  process.exitCode = 2;
}
