// SPDX-License-Identifier: Apache-2.0
// The plugin's `.mcp.json` and the root Agent Plugins `mcp.json`. Import-free on purpose: the release script
// (`scripts/release.ts sync-version`) runs it under plain Node to rewrite the files when the version changes.
//
// The plugin prompts for the instance URL and a sensitive API key (`userConfig` in its manifest) and the
// client substitutes them: nothing secret is ever written in the file.
//
// Neither starts the server in the open project, where npx would run what that folder brings along: the plugin has a
// launcher (`launch.mjs`, whose pinned version the release script keeps in step), the Agent Plugins entry names its `cwd`.

export const PLUGIN_PATH = 'plugins/mirakl-bridge';

export function pluginMcpJson(): string {
  // Written out by hand in the shape the formatter keeps, so a formatted file equals the generated one.
  return `{
  "mcpServers": {
    "mirakl": {
      "command": "node",
      "args": ["\${CLAUDE_PLUGIN_ROOT}/launch.mjs"],
      "env": {
        "MB_URL": "\${user_config.url}",
        "MB_ROLE": "\${user_config.role}",
        "MB_API_KEY": "\${user_config.api_key}"
      }
    }
  }
}
`;
}

export const AGENT_PLUGINS_SPEC_VERSION = '1.0.0';

/**
 * The root `mcp.json` (Agent Plugins 1.0.0). The spec forbids secrets in `env`, so the entry carries none: the client
 * supplies MB_URL and a credential (or MB_CONFIG) the way it manages credentials, and the server serves its
 * setup tool until it has them. The settings are described under the manifest's `extensions` entry.
 */
export function agentPluginMcpJson(version: string): string {
  return `{
  "$schema": "https://agent-plugins.org/schemas/${AGENT_PLUGINS_SPEC_VERSION}/mcp.schema.json",
  "mcpServers": {
    "mirakl": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "mirakl-bridge@${version}"],
      "cwd": "\${PLUGIN_ROOT}"
    }
  }
}
`;
}
