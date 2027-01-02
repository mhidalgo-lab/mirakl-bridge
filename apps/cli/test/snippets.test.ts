// SPDX-License-Identifier: Apache-2.0
import { readFileSync } from 'node:fs';
import { CLIENT_IDS, clientSnippets, TOKEN_PLACEHOLDER } from '@mirakl-bridge/admin-ui/snippets';
import { parse as parseToml } from 'smol-toml';
import { describe, expect, it } from 'vitest';
import { main } from '../src/main.ts';
import { agentPluginMcpJson, pluginMcpJson } from '../src/plugin-mcp.ts';
import { CLIENTS, remoteSnippet, snippet, workspaceEndpoint } from '../src/snippets.ts';

const root = new URL('../../../', import.meta.url);
const text = (path: string): string => readFileSync(new URL(path, root), 'utf8');
const version = (JSON.parse(text('apps/cli/package.json')) as { version: string }).version;

const run = async (...args: string[]) => {
  const out: string[] = [];
  const err: string[] = [];
  const code = await main(args, { env: {}, out: (t) => out.push(t), err: (t) => err.push(t) });
  return { code, out: out.join('\n'), err: err.join('\n') };
};

describe('client snippets', () => {
  it('never contain a key, only placeholders, and parse in their format', () => {
    for (const c of CLIENTS) {
      const s = snippet(c);
      expect(s, c).toContain('mirakl-bridge');
      expect(s, c).toMatch(/<your-shop-api-key>|\$\{input:mb-api-key\}/);
      if (c === 'codex') expect(() => parseToml(s)).not.toThrow();
      else if (c !== 'claude-code') expect(() => JSON.parse(s), c).not.toThrow();
    }
  });

  it('has a remote form for every client, the same text the panel shows', () => {
    const endpoint = { url: 'https://bridge.example.com/w/harbor/mcp', slug: 'harbor' };
    const panel = clientSnippets({ name: 'mirakl-harbor', url: endpoint.url, token: TOKEN_PLACEHOLDER });
    for (const c of CLIENTS) {
      const { code } = remoteSnippet(c, endpoint);
      expect(code, c).toBe(panel.find((s) => s.id === c)?.code);
      expect(code, c).toContain(TOKEN_PLACEHOLDER);
      expect(code, c).toContain(endpoint.url);
      if (c === 'codex') expect(() => parseToml(code)).not.toThrow();
      else if (c !== 'claude-code') expect(() => JSON.parse(code), c).not.toThrow();
    }
    // The panel offers every client the CLI does (and a generic form).
    expect([...CLIENT_IDS].sort()).toEqual([...CLIENTS, 'generic'].sort());
  });

  it('refuses a workspace address that is not one, without repeating it', async () => {
    for (const bad of [
      'http://bridge.example.com/w/harbor/mcp',
      'https://user:hunter2@bridge.example.com/w/harbor/mcp',
      'https://bridge.example.com/w/harbor/mcp?token=hunter2',
      'https://bridge.example.com/w/$(hunter2)/mcp',
      'https://bridge.example.com/elsewhere',
      'hunter2',
    ]) {
      expect(workspaceEndpoint(bad), bad).toBeUndefined();
      const r = await run('config', 'snippet', 'cursor', '--remote', bad);
      expect(r.code).toBe(2);
      expect(r.out + r.err).not.toContain('hunter2');
    }
  });

  it('prints the local or the remote form from the command line', async () => {
    expect((await run('config', 'snippet', 'codex')).out).toBe(snippet('codex'));
    const remote = await run('config', 'snippet', 'vscode', '--remote');
    expect(remote.code).toBe(0);
    expect(JSON.parse(remote.out).servers['mirakl-your-workspace'].type).toBe('http');
    expect((await run('config', 'snippet', 'vscode', '--token', 'x')).code).toBe(2);
    expect((await run('config', 'snippet', 'emacs')).code).toBe(2);
  });
});

describe('committed plugin files', () => {
  it('match the generators for the current version', () => {
    expect(text('plugins/mirakl-bridge/.mcp.json')).toBe(pluginMcpJson());
    expect(text('plugins/mirakl-bridge/launch.mjs')).toContain(`'npx -y mirakl-bridge@${version}'`);
    expect(text('mcp.json')).toBe(agentPluginMcpJson(version));
    expect(JSON.parse(text('plugins/mirakl-bridge/.claude-plugin/plugin.json')).version).toBe(version);
  });
});
