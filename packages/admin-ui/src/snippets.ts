// SPDX-License-Identifier: Apache-2.0
// Client configuration for a workspace's MCP endpoint (P4-06): one pure builder per client, text only (the connect page
// renders it escaped inside <pre>). Every shape follows the client's public documentation:
//  - Claude Code: `claude mcp add --transport http <name> <url> --header "Authorization: Bearer <token>"`
//    https://code.claude.com/docs/en/mcp
//  - Claude Desktop: remote servers go through the `mcp-remote` bridge in `claude_desktop_config.json`, with the header
//    value kept in `env` so the argument has no space (https://www.npmjs.com/package/mcp-remote)
//  - VS Code: `.vscode/mcp.json`, top-level `servers`, `type: "http"` (https://code.visualstudio.com/docs/copilot/customization/mcp-servers)
//  - Cursor: `~/.cursor/mcp.json` or `.cursor/mcp.json`, top-level `mcpServers`, `url` + `headers` (https://docs.cursor.com/context/mcp)
//  - Windsurf: `~/.codeium/windsurf/mcp_config.json`, top-level `mcpServers`, `serverUrl` + `headers`
//    (https://docs.devin.ai/windsurf/plugins/cascade/mcp.md, read 2026-12-22)
//  - Codex: `~/.codex/config.toml`, `[mcp_servers.<name>]`, `url` + `http_headers`
//    (https://learn.chatgpt.com/docs/extend/mcp, read 2026-12-22)
//  - GitHub Copilot CLI: `~/.copilot/mcp-config.json`, `mcpServers`, `type: "http"`, `tools`
//    (https://docs.github.com/en/copilot/how-tos/copilot-cli/customize-copilot/add-mcp-servers, read 2026-12-22)
//  - Gemini CLI: `~/.gemini/settings.json`, `mcpServers`, `httpUrl` (`url` there means SSE)
//    (https://github.com/google-gemini/gemini-cli/blob/main/docs/tools/mcp-server.md, read 2026-12-22)
//  - Zed: `settings.json`, `context_servers`, `url` + `headers` (https://zed.dev/docs/ai/mcp, read 2026-12-22)
// The CLI's `config snippet <client> --remote` prints these same builders, so the two cannot drift.
// With no token yet the snippets carry a placeholder, never a real secret.

export const CLIENT_IDS = [
  'claude-code',
  'claude-desktop',
  'vscode',
  'cursor',
  'windsurf',
  'codex',
  'copilot-cli',
  'gemini-cli',
  'zed',
  'generic',
] as const;
export type ClientId = (typeof CLIENT_IDS)[number];

/** What a snippet needs. `name` is a server label (letters, digits, `-`); `token` is the device token or a placeholder. */
export interface SnippetInput {
  readonly name: string;
  /** The workspace endpoint, `https://<host>/w/<slug>/mcp`. */
  readonly url: string;
  readonly token: string;
}

export interface ClientSnippet {
  readonly id: ClientId;
  readonly label: string;
  /** Where the text goes, in words. */
  readonly where: string;
  readonly language: 'shell' | 'json' | 'toml';
  readonly code: string;
}

/** Shown in place of the token before one exists. */
export const TOKEN_PLACEHOLDER = '<your-device-token>';

const json = (value: unknown): string => JSON.stringify(value, null, 2);
const bearer = (token: string): string => `Bearer ${token}`;

/** A server label that is safe in a shell word and a JSON key: anything else becomes `-`. */
export function serverName(slug: string): string {
  const cleaned = `mirakl-${slug}`.replace(/[^A-Za-z0-9-]/g, '-').slice(0, 48);
  return cleaned;
}

export function claudeCode(i: SnippetInput): string {
  // One line, so that it pastes into PowerShell too, which does not continue lines with a backslash. The URL is quoted
  // for the brackets of an IPv6 address; the token alphabet needs no escaping inside the header's quotes.
  return `claude mcp add --transport http ${i.name} "${i.url}" --header "Authorization: ${bearer(i.token)}"`;
}

export function claudeDesktop(i: SnippetInput): string {
  return json({
    mcpServers: {
      [i.name]: {
        command: 'npx',
        // biome-ignore lint/suspicious/noTemplateCurlyInString: mcp-remote expands ${...} from `env`, not a template.
        args: ['-y', 'mcp-remote', i.url, '--header', 'Authorization:${MB_AUTH}'],
        env: { MB_AUTH: bearer(i.token) },
      },
    },
  });
}

export function vscode(i: SnippetInput): string {
  return json({
    servers: { [i.name]: { type: 'http', url: i.url, headers: { Authorization: bearer(i.token) } } },
  });
}

export function cursor(i: SnippetInput): string {
  return json({ mcpServers: { [i.name]: { url: i.url, headers: { Authorization: bearer(i.token) } } } });
}

export function windsurf(i: SnippetInput): string {
  return json({
    mcpServers: { [i.name]: { serverUrl: i.url, headers: { Authorization: bearer(i.token) } } },
  });
}

export function codex(i: SnippetInput): string {
  // JSON string escaping is valid for a TOML basic string.
  return [
    `[mcp_servers.${i.name}]`,
    `url = ${JSON.stringify(i.url)}`,
    `http_headers = { Authorization = ${JSON.stringify(bearer(i.token))} }`,
  ].join('\n');
}

export function copilotCli(i: SnippetInput): string {
  return json({
    mcpServers: {
      [i.name]: { type: 'http', url: i.url, headers: { Authorization: bearer(i.token) }, tools: ['*'] },
    },
  });
}

export function geminiCli(i: SnippetInput): string {
  return json({ mcpServers: { [i.name]: { httpUrl: i.url, headers: { Authorization: bearer(i.token) } } } });
}

export function zed(i: SnippetInput): string {
  return json({
    context_servers: { [i.name]: { url: i.url, headers: { Authorization: bearer(i.token) } } },
  });
}

/** For any other client that speaks streamable HTTP: the URL and the one header. */
export function generic(i: SnippetInput): string {
  return json({ url: i.url, headers: { Authorization: bearer(i.token) } });
}

export function clientSnippets(i: SnippetInput): ClientSnippet[] {
  return [
    {
      id: 'claude-code',
      label: 'Claude Code',
      where: 'Run this in a terminal.',
      language: 'shell',
      code: claudeCode(i),
    },
    {
      id: 'claude-desktop',
      label: 'Claude Desktop',
      where:
        'Add the entry to claude_desktop_config.json (Settings, Developer, Edit Config). It uses the mcp-remote bridge, which needs Node.js.',
      language: 'json',
      code: claudeDesktop(i),
    },
    {
      id: 'vscode',
      label: 'VS Code',
      where: 'Save as .vscode/mcp.json in your project, or run "MCP: Open User Configuration".',
      language: 'json',
      code: vscode(i),
    },
    {
      id: 'cursor',
      label: 'Cursor',
      where: 'Save as ~/.cursor/mcp.json (all projects) or .cursor/mcp.json (one project).',
      language: 'json',
      code: cursor(i),
    },
    {
      id: 'windsurf',
      label: 'Windsurf',
      where:
        'Add the entry to mcp_config.json (Cascade, "Open MCP config file"): ~/.config/devin/ in current releases, ~/.codeium/windsurf/ in older ones.',
      language: 'json',
      code: windsurf(i),
    },
    {
      id: 'codex',
      label: 'Codex',
      where: 'Add the table to ~/.codex/config.toml.',
      language: 'toml',
      code: codex(i),
    },
    {
      id: 'copilot-cli',
      label: 'GitHub Copilot CLI',
      where: 'Add the entry to ~/.copilot/mcp-config.json.',
      language: 'json',
      code: copilotCli(i),
    },
    {
      id: 'gemini-cli',
      label: 'Gemini CLI',
      where: 'Add the entry to ~/.gemini/settings.json.',
      language: 'json',
      code: geminiCli(i),
    },
    {
      id: 'zed',
      label: 'Zed',
      where: 'Add the entry to your settings.json (command "zed: open settings file").',
      language: 'json',
      code: zed(i),
    },
    {
      id: 'generic',
      label: 'Any other client',
      where: 'Streamable HTTP: the URL, and this header on every request.',
      language: 'json',
      code: generic(i),
    },
  ];
}
