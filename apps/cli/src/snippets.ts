// SPDX-License-Identifier: Apache-2.0
// Client configuration snippets (`mirakl-bridge config snippet <client>`). Placeholders only: a snippet never
// contains a real key. Every copy of a client entry in the docs is generated from here.

export const CLIENTS = ['claude-code', 'claude-desktop', 'cursor', 'vscode'] as const;
export type Client = (typeof CLIENTS)[number];

const ENV = {
  MB_URL: 'https://<your-marketplace>.mirakl.net',
  MB_API_KEY: '<your-shop-api-key>',
};

export function snippet(client: Client): string {
  switch (client) {
    case 'claude-code':
      return [
        'claude mcp add mirakl \\',
        ...Object.entries(ENV).map(([k, v]) => `  -e ${k}='${v}' \\`),
        '  -- npx -y mirakl-bridge',
      ].join('\n');
    case 'claude-desktop':
    case 'cursor':
      return JSON.stringify(
        { mcpServers: { mirakl: { command: 'npx', args: ['-y', 'mirakl-bridge'], env: ENV } } },
        null,
        2,
      );
    case 'vscode':
      return JSON.stringify(
        {
          inputs: [
            { type: 'promptString', id: 'mb-api-key', description: 'Mirakl shop API key', password: true },
          ],
          servers: {
            mirakl: {
              type: 'stdio',
              command: 'npx',
              args: ['-y', 'mirakl-bridge'],
              // biome-ignore lint/suspicious/noTemplateCurlyInString: VS Code input variable, not a template.
              env: { ...ENV, MB_API_KEY: '${input:mb-api-key}' },
            },
          },
        },
        null,
        2,
      );
  }
}
