// SPDX-License-Identifier: Apache-2.0
import { createLogger, outboundFetch, VERSION } from '@mirakl-bridge/core';
import { ConfigError, type LoadedConfig, loadConfig, MissingCredentialError } from './config.ts';
import { doctor } from './doctor.ts';
import {
  CLIENTS,
  type Client,
  REMOTE_PLACEHOLDER_URL,
  remoteSnippet,
  snippet,
  workspaceEndpoint,
} from './snippets.ts';
import { selectTools, startStdio } from './stdio.ts';

export interface Io {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly out: (text: string) => void;
  readonly err: (text: string) => void;
  /** Standard input, for `admin` commands that read a secret. */
  readonly stdin?: NodeJS.ReadableStream & { isTTY?: boolean; setRawMode?(mode: boolean): unknown };
}

const USAGE = `mirakl-bridge ${VERSION} — unofficial, read-only MCP server for Mirakl marketplaces (not affiliated with Mirakl)

Usage:
  mirakl-bridge [stdio]              Serve MCP over stdio (default)
  mirakl-bridge doctor               Check the configuration and connection (read-only)
  mirakl-bridge doctor --clients     Check the MCP client configuration files on this computer
  mirakl-bridge doctor --server <url>
                                         Check a team server and, with --secret-env or --secret-stdin, a device token
  mirakl-bridge keychain <verb> <name>
                                         Keep a key in the OS keychain: store, check, delete (run \`keychain help\`)
  mirakl-bridge config snippet <client> [--remote [<workspace url>]]
                                         Print a client configuration, for the local server or a team server
                                         (${CLIENTS.join(', ')})
  mirakl-bridge serve                Run the team server (HTTP; MB_DATABASE, MB_MASTER_KEY, MB_PUBLIC_URL, ...)
  mirakl-bridge admin <resource> <verb>
                                         Manage a team server: init, instance, credential, workspace, grant,
                                         token, user, audit, key (run \`admin help\`)
  mirakl-bridge version              Print the version
  mirakl-bridge help                 This text

Configuration of stdio comes from MB_* environment variables or an MB_CONFIG YAML file;
see https://github.com/mhidalgo-lab/mirakl-bridge/blob/main/docs/guide/configuration.md
The team server is set up as in https://github.com/mhidalgo-lab/mirakl-bridge/blob/main/docs/guide/self-hosting.md`;

/** The commands of `mirakl-bridge`: part of the public contract (ADR-0035). The switch below is checked against it. */
export const COMMAND_NAMES = [
  'stdio',
  'serve',
  'admin',
  'doctor',
  'keychain',
  'config',
  'version',
  'help',
] as const;
type CommandName = (typeof COMMAND_NAMES)[number];
/** Other spellings of a command. */
export const COMMAND_ALIASES = {
  '--version': 'version',
  '-v': 'version',
  '--help': 'help',
  '-h': 'help',
} as const satisfies Record<string, CommandName>;

const commandOf = (word: string): CommandName | undefined =>
  Object.hasOwn(COMMAND_ALIASES, word)
    ? COMMAND_ALIASES[word as keyof typeof COMMAND_ALIASES]
    : COMMAND_NAMES.find((name) => name === word);

/** `config snippet <client> [--remote [<workspace url>]]`. Takes no key and no token: snippets hold placeholders. */
function configCommand(args: readonly string[], io: Io): number {
  const [sub, client, flag, url, ...extra] = args;
  const usage = `Usage: mirakl-bridge config snippet <${CLIENTS.join('|')}> [--remote [<workspace url>]]`;
  if (
    sub !== 'snippet' ||
    !(CLIENTS as readonly string[]).includes(client ?? '') ||
    (flag !== undefined && flag !== '--remote') ||
    extra.length > 0
  ) {
    io.err(usage);
    return 2;
  }
  if (flag === undefined) {
    io.out(snippet(client as Client));
    return 0;
  }
  const endpoint = workspaceEndpoint(url ?? REMOTE_PLACEHOLDER_URL);
  if (endpoint === undefined) {
    // The value is not repeated: it may hold a token pasted by mistake.
    io.err(
      'The workspace address is https://<server>/w/<workspace>/mcp (http only for this machine), without credentials or a query.',
    );
    return 2;
  }
  const remote = remoteSnippet(client as Client, endpoint);
  io.out(remote.code);
  io.err(remote.where);
  return 0;
}

/**
 * The configuration of a stdio server. An address without any credential starts the setup tool (ADR-0034): a client
 * that only shows "failed to start" would not say what is missing. Every other mistake still ends the process.
 */
export function stdioConfig(env: Io['env']): LoadedConfig {
  try {
    return loadConfig(env);
  } catch (error) {
    if (!(error instanceof MissingCredentialError)) throw error;
    // An unknown name in MB_TOOLS stays fatal too.
    selectTools(error.config);
    return { kind: 'setup', logLevel: error.config.logLevel };
  }
}

/** Exit code, or 'serving' while the stdio server runs. */
export async function main(argv: readonly string[], io: Io): Promise<number | 'serving'> {
  const [word = 'stdio', ...rest] = argv;
  const command = commandOf(word);
  try {
    switch (command) {
      case 'version':
        io.out(VERSION);
        return 0;
      case 'help':
        io.out(USAGE);
        return 0;
      case 'config':
        return configCommand(rest, io);
      case 'keychain': {
        const { runKeychain } = await import('./keychain/command.ts');
        const { Keychain } = await import('./keychain/keychain.ts');
        return await runKeychain(
          rest,
          { env: io.env, out: io.out, err: io.err, stdin: io.stdin },
          new Keychain(),
        );
      }
      case 'doctor': {
        if (rest.length > 0) {
          const { runDoctorChecks } = await import('./checks/command.ts');
          return await runDoctorChecks(rest, { env: io.env, out: io.out, err: io.err, stdin: io.stdin });
        }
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
        startStdio(stdioConfig(io.env));
        return 'serving';
      }
      case 'serve': {
        if (rest.length > 0) {
          io.err('mirakl-bridge serve takes no arguments: it is configured with MB_* environment variables.');
          return 2;
        }
        // Loaded on demand: the team server (and the panel's JSX) stays out of the stdio path.
        const { runServe } = await import('./serve/index.ts');
        await runServe(io.env);
        return 'serving';
      }
      case 'admin': {
        const { runAdmin } = await import('./admin/index.ts');
        return await runAdmin(rest, { env: io.env, out: io.out, err: io.err, stdin: io.stdin });
      }
      case undefined:
        io.err(`Unknown command.\n\n${USAGE}`);
        return 2;
      default:
        return command satisfies never;
    }
  } catch (error) {
    if (error instanceof ConfigError) {
      io.err(`Configuration error: ${error.message}`);
      return 1;
    }
    throw error;
  }
}
