// SPDX-License-Identifier: Apache-2.0
// Where the MCP clients keep their server entries, per system (sources: docs/reference/compatibility.md). Data only:
// `doctor --clients` reads exactly these files and nothing they point to.
import { posix, win32 } from 'node:path';
import type { Env } from '../config.ts';

export type ClientId =
  | 'claude-code'
  | 'claude-desktop'
  | 'cursor'
  | 'vscode'
  | 'windsurf'
  | 'codex'
  | 'copilot-cli'
  | 'gemini-cli'
  | 'zed'
  | 'project';

export interface ConfigFile {
  readonly client: ClientId;
  readonly label: string;
  readonly path: string;
  /** `jsonc`: the client accepts comments and trailing commas. */
  readonly format: 'json' | 'jsonc' | 'toml';
  /** The keys under which this file holds server entries. */
  readonly keys: readonly string[];
  readonly maxBytes: number;
}

export interface Host {
  readonly platform: NodeJS.Platform;
  readonly home: string;
  readonly cwd: string;
  readonly env: Env;
}

const MIB = 1024 * 1024;
/** `~/.claude.json` also holds Claude Code's own state, so it grows far beyond a configuration file. */
const CLAUDE_STATE_BYTES = 32 * MIB;

export function configFiles(host: Host): ConfigFile[] {
  const { platform, home, cwd, env } = host;
  const { join } = platform === 'win32' ? win32 : posix;
  const set = (name: string): string | undefined => {
    const v = env[name];
    return v === undefined || v.trim() === '' ? undefined : v;
  };
  const appData = set('APPDATA') ?? join(home, 'AppData', 'Roaming');
  const xdg = set('XDG_CONFIG_HOME') ?? join(home, '.config');
  /** The per-user application folder of desktop apps. */
  const appDir =
    platform === 'win32'
      ? appData
      : platform === 'darwin'
        ? join(home, 'Library', 'Application Support')
        : xdg;

  const file = (
    client: ClientId,
    label: string,
    path: string,
    extra: Partial<Pick<ConfigFile, 'format' | 'keys' | 'maxBytes'>> = {},
  ): ConfigFile => ({
    client,
    label,
    path,
    format: 'json',
    keys: ['mcpServers'],
    maxBytes: MIB,
    ...extra,
  });
  const vscode = { format: 'jsonc', keys: ['servers', 'mcpServers'] } as const;
  const zed = { format: 'jsonc', keys: ['context_servers'] } as const;
  const gemini = { format: 'jsonc' } as const;
  const codex = { format: 'toml', keys: ['mcp_servers'] } as const;
  const claude = { maxBytes: CLAUDE_STATE_BYTES } as const;
  const claudeDir = set('CLAUDE_CONFIG_DIR');

  const files: ConfigFile[] = [
    file('claude-code', 'Claude Code', join(home, '.claude.json'), claude),
    ...(claudeDir === undefined
      ? []
      : [file('claude-code', 'Claude Code', join(claudeDir, '.claude.json'), claude)]),
    file('claude-desktop', 'Claude Desktop', join(appDir, 'Claude', 'claude_desktop_config.json')),
    file('cursor', 'Cursor', join(home, '.cursor', 'mcp.json')),
    file('vscode', 'VS Code', join(appDir, 'Code', 'User', 'mcp.json'), vscode),
    file('vscode', 'VS Code Insiders', join(appDir, 'Code - Insiders', 'User', 'mcp.json'), vscode),
    file('windsurf', 'Windsurf', join(platform === 'win32' ? appData : xdg, 'devin', 'mcp_config.json')),
    file('windsurf', 'Windsurf', join(home, '.codeium', 'windsurf', 'mcp_config.json')),
    file('windsurf', 'Windsurf', join(home, '.codeium', 'mcp_config.json')),
    file('codex', 'Codex', join(set('CODEX_HOME') ?? join(home, '.codex'), 'config.toml'), codex),
    file(
      'copilot-cli',
      'GitHub Copilot CLI',
      join(set('COPILOT_HOME') ?? join(home, '.copilot'), 'mcp-config.json'),
    ),
    file('gemini-cli', 'Gemini CLI', join(home, '.gemini', 'settings.json'), gemini),
    file(
      'zed',
      'Zed',
      platform === 'win32'
        ? join(appData, 'Zed', 'settings.json')
        : join(home, '.config', 'zed', 'settings.json'),
      zed,
    ),
    // The files of the folder `doctor` runs in.
    file('project', 'project, Claude Code', join(cwd, '.mcp.json')),
    file('project', 'project, VS Code', join(cwd, '.vscode', 'mcp.json'), vscode),
    file('project', 'project, Cursor', join(cwd, '.cursor', 'mcp.json')),
    file('project', 'project, Windsurf', join(cwd, '.devin', 'mcp_config.json')),
    file('project', 'project, Windsurf local', join(cwd, '.devin', 'mcp_config.local.json')),
    file('codex', 'project, Codex', join(cwd, '.codex', 'config.toml'), codex),
    file('gemini-cli', 'project, Gemini CLI', join(cwd, '.gemini', 'settings.json'), gemini),
    file('zed', 'project, Zed', join(cwd, '.zed', 'settings.json'), zed),
  ];
  // The same file reached twice (the folder is the home folder) is read once.
  return files.filter((f, i) => files.findIndex((g) => g.path === f.path) === i);
}
