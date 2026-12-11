// SPDX-License-Identifier: Apache-2.0
import { createLogger, outboundFetch, VERSION } from '@mirakl-bridge/core';
import { ConfigError, loadConfig } from './config.ts';
import { doctor } from './doctor.ts';
import { CLIENTS, type Client, snippet } from './snippets.ts';
import { startStdio } from './stdio.ts';

export interface Io {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly out: (text: string) => void;
  readonly err: (text: string) => void;
}

const USAGE = `mirakl-bridge ${VERSION} — unofficial, read-only MCP server for Mirakl marketplaces (not affiliated with Mirakl)

Usage:
  mirakl-bridge [stdio]              Serve MCP over stdio (default)
  mirakl-bridge doctor               Check the configuration and connection (read-only)
  mirakl-bridge config snippet <client>
                                         Print a client configuration (${CLIENTS.join(', ')})
  mirakl-bridge version              Print the version
  mirakl-bridge help                 This text

Configuration comes from MB_* environment variables or an MB_CONFIG YAML file;
see https://github.com/mhidalgo-lab/mirakl-bridge/blob/main/docs/guide/configuration.md`;

/** Exit code, or 'serving' while the stdio server runs. */
export async function main(argv: readonly string[], io: Io): Promise<number | 'serving'> {
  const [command = 'stdio', ...rest] = argv;
  try {
    switch (command) {
      case 'version':
      case '--version':
      case '-v':
        io.out(VERSION);
        return 0;
      case 'help':
      case '--help':
      case '-h':
        io.out(USAGE);
        return 0;
      case 'config': {
        const [sub, client] = rest;
        if (sub !== 'snippet' || !(CLIENTS as readonly string[]).includes(client ?? '')) {
          io.err(`Usage: mirakl-bridge config snippet <${CLIENTS.join('|')}>`);
          return 2;
        }
        io.out(snippet(client as Client));
        return 0;
      }
      case 'doctor': {
        const config = loadConfig(io.env);
        if (config.kind === 'setup') {
          io.err(
            'Not configured: set MB_URL and one credential (MB_API_KEY, MB_TOKEN or MB_OAUTH_CLIENT_ID/MB_OAUTH_CLIENT_SECRET), or MB_CONFIG. See docs/guide/configuration.md.',
          );
          return 1;
        }
        return await doctor(
          config,
          { fetch: outboundFetch, logger: createLogger({ level: 'error' }) },
          io.out,
        );
      }
      case 'stdio': {
        const config = loadConfig(io.env);
        startStdio(config);
        return 'serving';
      }
      default:
        io.err(`Unknown command "${command.slice(0, 40)}".\n\n${USAGE}`);
        return 2;
    }
  } catch (error) {
    if (error instanceof ConfigError) {
      io.err(`Configuration error: ${error.message}`);
      return 1;
    }
    throw error;
  }
}
