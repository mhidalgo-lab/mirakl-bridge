// SPDX-License-Identifier: Apache-2.0
// `mirakl-bridge keychain <store|check|delete> <name>`: keys in the OS keychain (ADR-0027). The secret is typed at a
// hidden prompt, piped, or taken from a named environment variable; it is never printed.
import { DEFAULT_TOKEN_URL } from '@mirakl-bridge/core';
import { type FlagSpec, parseFlags, rejectSecretFlags, UsageError } from '../admin/args.ts';
import { readSecret, type TtyLike } from '../admin/secret.ts';
import type { Env } from '../config.ts';
import { bindingFor, itemName, type Keychain, KeychainError, KINDS, type SecretKind } from './keychain.ts';

export interface KeychainIo {
  readonly env: Env;
  readonly out: (text: string) => void;
  readonly err: (text: string) => void;
  readonly stdin?: TtyLike | undefined;
}

export const KEYCHAIN_USAGE = `Usage:
  mirakl-bridge keychain store <name> --url <instance> [--kind ${KINDS.join('|')}] [--token-url <url>]
                                      [--secret-env NAME]
      Store a secret for that instance. It is read from a hidden prompt (or piped on standard input),
      or from the environment variable named by --secret-env. Never give it on the command line.
  mirakl-bridge keychain check <name>    Say whether the key is there and what it was stored for
  mirakl-bridge keychain delete <name>   Remove it

Then use keychain:<name> where the configuration expects the secret, e.g. MB_API_KEY=keychain:<name>.`;

/** The verbs the parser accepts (besides `help`): part of the public contract (ADR-0035). */
export const KEYCHAIN_VERBS = ['store', 'check', 'delete'] as const;

export const STORE_FLAGS: FlagSpec = {
  url: 'string',
  kind: 'string',
  'token-url': 'string',
  'secret-stdin': 'boolean',
  'secret-env': 'string',
};

async function run(args: readonly string[], io: KeychainIo, keychain: Keychain): Promise<number> {
  rejectSecretFlags(args);
  const [word, ...rest] = args;
  if (word === undefined || word === 'help' || word === '--help') {
    io.out(KEYCHAIN_USAGE);
    return 0;
  }
  const verb = KEYCHAIN_VERBS.find((v) => v === word);
  if (verb === undefined) throw new UsageError(KEYCHAIN_USAGE);
  const { flags, positionals } = parseFlags(rest, verb === 'store' ? STORE_FLAGS : {});
  // The message never repeats the arguments: an extra one may be a secret.
  if (positionals.length !== 1) throw new UsageError(`keychain ${verb} takes one name.\n${KEYCHAIN_USAGE}`);
  const name = itemName(positionals[0] as string);
  if (verb === 'delete') {
    if (!keychain.delete(name)) {
      io.err(`There is no key "${name}" in the ${keychain.label}.`);
      return 1;
    }
    io.out(`Deleted "${name}" from the ${keychain.label}.`);
    return 0;
  }
  if (verb === 'check') {
    const item = keychain.read(name);
    if (item === undefined) {
      io.err(`There is no key "${name}" in the ${keychain.label}.`);
      return 1;
    }
    io.out(
      `"${name}" is in the ${keychain.label}: ${item.kind} for ${item.instance}${item.tokenUrl === undefined ? '' : `, token URL ${item.tokenUrl}`}.`,
    );
    return 0;
  }
  const url = flags['url'] as string | undefined;
  if (url === undefined) throw new UsageError('keychain store needs --url, the instance the key is for.');
  const kind = (flags['kind'] ?? 'api-key') as SecretKind;
  if (!KINDS.includes(kind)) throw new UsageError(`--kind must be one of ${KINDS.join(', ')}.`);
  const tokenUrl = flags['tokenUrl'] as string | undefined;
  if (tokenUrl !== undefined && kind !== 'oauth-client-secret')
    throw new UsageError('--token-url only goes with --kind oauth-client-secret.');
  const binding = bindingFor(
    kind,
    url,
    kind === 'oauth-client-secret' ? (tokenUrl ?? DEFAULT_TOKEN_URL) : undefined,
  );
  const fromEnv = flags['secretEnv'] as string | undefined;
  const secret = await readSecret(
    {
      env: fromEnv,
      stdin: (flags['secretStdin'] as boolean | undefined) ?? fromEnv === undefined,
    },
    io.env,
    io.stdin,
    (text) => io.err(text.replace(/\n$/, '')),
  );
  keychain.write(name, binding, secret);
  io.out(
    `Stored "${name}" in the ${keychain.label}: ${binding.kind} for ${binding.instance}. Use it as keychain:${name} in the configuration.`,
  );
  return 0;
}

export async function runKeychain(
  args: readonly string[],
  io: KeychainIo,
  keychain: Keychain,
): Promise<number> {
  try {
    return await run(args, io, keychain);
  } catch (error) {
    if (error instanceof UsageError) {
      io.err(error.message);
      return 2;
    }
    if (error instanceof KeychainError) {
      io.err(error.message);
      return 1;
    }
    throw error;
  }
}
