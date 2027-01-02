// SPDX-License-Identifier: Apache-2.0
// Client configuration snippets (`mirakl-bridge config snippet <client>`). Placeholders only: a snippet never
// contains a real key or token. Two forms: the local stdio server (here) and a remote team server (the builders of the
// admin panel, shared). Sources and dates of each format: docs/reference/compatibility.md.

import { clientSnippets, serverName, TOKEN_PLACEHOLDER } from '@mirakl-bridge/admin-ui/snippets';

export const CLIENTS = [
  'claude-code',
  'claude-desktop',
  'cursor',
  'vscode',
  'windsurf',
  'codex',
  'copilot-cli',
  'gemini-cli',
  'zed',
] as const;
export type Client = (typeof CLIENTS)[number];

const ENV = {
  MB_URL: 'https://<your-marketplace>.mirakl.net',
  MB_API_KEY: '<your-shop-api-key>',
};

/**
 * The installed program, not npx: a client starts it in the open project, and npx runs what that folder brings along
 * (`node_modules/.bin`, also for its own shell), with the credentials of the entry.
 */
const PROGRAM = { command: 'mirakl-bridge', args: [] as string[] };

const json = (value: unknown): string => JSON.stringify(value, null, 2);

export function snippet(client: Client): string {
  switch (client) {
    case 'claude-code':
      return [
        'claude mcp add mirakl \\',
        ...Object.entries(ENV).map(([k, v]) => `  -e ${k}='${v}' \\`),
        '  -- mirakl-bridge',
      ].join('\n');
    case 'claude-desktop':
    case 'cursor':
    case 'windsurf':
    case 'gemini-cli':
      return json({ mcpServers: { mirakl: { ...PROGRAM, env: ENV } } });
    case 'copilot-cli':
      return json({ mcpServers: { mirakl: { type: 'local', ...PROGRAM, env: ENV, tools: ['*'] } } });
    case 'zed':
      return json({ context_servers: { mirakl: { ...PROGRAM, env: ENV } } });
    case 'codex':
      return [
        '[mcp_servers.mirakl]',
        `command = "${PROGRAM.command}"`,
        `args = ${JSON.stringify(PROGRAM.args)}`,
        '',
        '[mcp_servers.mirakl.env]',
        ...Object.entries(ENV).map(([k, v]) => `${k} = ${JSON.stringify(v)}`),
      ].join('\n');
    case 'vscode':
      return json({
        inputs: [
          { type: 'promptString', id: 'mb-api-key', description: 'Mirakl shop API key', password: true },
        ],
        servers: {
          mirakl: {
            type: 'stdio',
            ...PROGRAM,
            // biome-ignore lint/suspicious/noTemplateCurlyInString: VS Code input variable, not a template.
            env: { ...ENV, MB_API_KEY: '${input:mb-api-key}' },
          },
        },
      });
  }
}

/** Stands for a workspace endpoint when the caller gave none. No angle brackets: it goes into a shell command. */
export const REMOTE_PLACEHOLDER_URL = 'https://mirakl-bridge.example.com/w/your-workspace/mcp';

/**
 * A workspace endpoint as it may go into a snippet, or undefined: https (http for this machine only), the path of a
 * workspace, nothing else. The text ends up in a shell command and in configuration files.
 */
export function workspaceEndpoint(value: string): { url: string; slug: string } | undefined {
  let u: URL;
  try {
    u = new URL(value);
  } catch {
    return undefined;
  }
  const loopback = /^(localhost|127\.\d+\.\d+\.\d+|\[::1\])$/.test(u.hostname);
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && loopback)) return undefined;
  if (u.username !== '' || u.password !== '' || u.search !== '' || u.hash !== '') return undefined;
  const slug = /^\/w\/([a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?)\/mcp$/.exec(u.pathname)?.[1];
  if (slug === undefined || !/^[A-Za-z0-9.:[\]-]+$/.test(u.host)) return undefined;
  return { url: `${u.origin}${u.pathname}`, slug };
}

/** The remote form for one client, with a placeholder where the device token goes, and where to put it. */
export function remoteSnippet(
  client: Client,
  endpoint: { url: string; slug: string },
): { code: string; where: string } {
  const found = clientSnippets({
    name: serverName(endpoint.slug),
    url: endpoint.url,
    token: TOKEN_PLACEHOLDER,
  }).find((s) => s.id === client);
  if (found === undefined) throw new Error(`no remote snippet for ${client}`);
  return { code: found.code, where: found.where };
}
