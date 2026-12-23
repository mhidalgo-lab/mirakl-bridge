// SPDX-License-Identifier: Apache-2.0
// The options of `doctor` (ADR-0034). Without any, `doctor` checks the configured connections as before (main.ts).
import { homedir, userInfo } from 'node:os';
import { tokenKind } from '@mirakl-bridge/auth';
import { type FlagSpec, UsageError } from '../admin/args.ts';
import { readSecret, type TtyLike } from '../admin/secret.ts';
import type { Env } from '../config.ts';
import { checkClients } from './clients.ts';
import type { Host } from './locations.ts';
import { checkServer, parseServerAddress } from './server.ts';

export const DOCTOR_USAGE = `Usage:
  mirakl-bridge doctor                     Check the configured connections (MB_*)
  mirakl-bridge doctor --clients           Check the MCP client configuration files on this computer (read only)
  mirakl-bridge doctor --server <url> [--secret-env NAME | --secret-stdin]
                                           Check a team server: https://<server>/w/<workspace>/mcp and a device token`;

export interface DoctorIo {
  readonly env: Env;
  readonly out: (text: string) => void;
  readonly err: (text: string) => void;
  readonly stdin?: TtyLike | undefined;
}

/** The options the parser accepts: part of the public contract (ADR-0035). */
export const DOCTOR_FLAGS = {
  clients: 'boolean',
  server: 'string',
  'secret-env': 'string',
  'secret-stdin': 'boolean',
} as const satisfies FlagSpec;

interface Options {
  clients: boolean;
  server?: string;
  secretEnv?: string;
  secretStdin: boolean;
}

/** Never repeats an argument it does not know: it may be a token typed in the wrong place. */
function parse(args: readonly string[]): Options {
  const options: Options = { clients: false, secretStdin: false };
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] as string;
    const value = (): string => {
      const next = args[++i];
      if (next === undefined || next.startsWith('--')) throw new UsageError(`${arg} needs a value.`);
      return next;
    };
    const flag = (Object.keys(DOCTOR_FLAGS) as (keyof typeof DOCTOR_FLAGS)[]).find((f) => arg === `--${f}`);
    switch (flag) {
      case 'clients':
        options.clients = true;
        break;
      case 'server':
        options.server = value();
        break;
      case 'secret-env':
        options.secretEnv = value();
        break;
      case 'secret-stdin':
        options.secretStdin = true;
        break;
      case undefined:
        throw new UsageError('Unknown option. A token is never given as an argument.');
      default:
        flag satisfies never;
    }
  }
  if (options.server === undefined && (options.secretStdin || options.secretEnv !== undefined))
    throw new UsageError('A token is only used with --server.');
  return options;
}

/** The user's folder. On Windows `HOME` is some shell's own idea of it, and an empty `HOME` is none. */
export function homeFolder(env: Env, platform: NodeJS.Platform): string {
  if (platform === 'win32') return homedir();
  const home = env['HOME'];
  if (home !== undefined && home.trim() !== '') return home;
  // `homedir()` repeats an empty HOME of the process.
  return homedir() || userInfo().homedir;
}

export async function runDoctorChecks(
  args: readonly string[],
  io: DoctorIo,
  host: Omit<Host, 'env'> = {
    platform: process.platform,
    home: homeFolder(io.env, process.platform),
    cwd: process.cwd(),
  },
): Promise<number> {
  try {
    const options = parse(args);
    let address: ReturnType<typeof parseServerAddress>;
    let token: string | undefined;
    if (options.server !== undefined) {
      address = parseServerAddress(options.server);
      if (address === undefined)
        throw new UsageError(
          '--server takes https://<server> or https://<server>/w/<workspace>/mcp (http only for this machine), without credentials or a query.',
        );
      if (options.secretStdin || options.secretEnv !== undefined) {
        if (address.workspace === undefined)
          throw new UsageError(
            'To check a token, give the workspace address: https://<server>/w/<workspace>/mcp.',
          );
        token = await readSecret(
          { stdin: options.secretStdin, env: options.secretEnv },
          io.env,
          io.stdin,
          io.err,
        );
        if (tokenKind(token) !== 'device')
          throw new UsageError('That is not a device token (mbd_...). Nothing was sent.');
      }
    }
    let code = 0;
    if (options.clients) code = await checkClients({ ...host, env: io.env }, io.out);
    if (address !== undefined) code = Math.max(code, await checkServer(address, token, io.env, io.out));
    return code;
  } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    io.err(`${error.message}\n\n${DOCTOR_USAGE}`);
    return 2;
  }
}
