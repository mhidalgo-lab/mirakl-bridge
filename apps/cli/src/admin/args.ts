// SPDX-License-Identifier: Apache-2.0
// Argument parsing for `admin`. No secret ever comes from here (L-007): a flag that looks like one is refused with the
// two safe ways to hand a secret over.
export class UsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UsageError';
  }
}

export type FlagKind = 'string' | 'boolean' | 'number' | 'list';
export type FlagSpec = Readonly<Record<string, FlagKind>>;

export interface Parsed {
  readonly flags: Record<string, string | number | boolean | string[]>;
  readonly positionals: string[];
}

/** Flags every command takes. */
export const GLOBAL_FLAGS: FlagSpec = {
  json: 'boolean',
  remote: 'boolean',
  local: 'boolean',
  help: 'boolean',
};

/** Names that would carry a secret on the command line. `--token-url`, `--secret-env` and the like are other names. */
const SECRET_FLAG =
  /^(?:secret|api-?key|key|token|password|passwd|passphrase|client-?secret|bearer|authorization)$/;

export const SECRET_HELP =
  'Secrets are never read from the command line (they end up in process lists and shell history). Use --secret-stdin to type or pipe the secret, or --secret-env NAME to read it from an environment variable.';

/**
 * Refuses a secret-looking flag anywhere in the arguments, before anything else is parsed: `--secret=value` placed
 * before the resource and verb, or after a command that does not know the flag, must be refused the same way.
 * Stops at `--`, after which everything is a plain argument.
 */
export function rejectSecretFlags(args: readonly string[]): void {
  for (const arg of args) {
    if (arg === '--') return;
    if (!arg.startsWith('--')) continue;
    const eq = arg.indexOf('=');
    const name = arg.slice(2, eq === -1 ? undefined : eq);
    if (SECRET_FLAG.test(name)) throw new UsageError(`--${name} is not accepted. ${SECRET_HELP}`);
  }
}

const camel = (s: string): string => s.replace(/-([a-z])/g, (_, c: string) => c.toUpperCase());

export function parseFlags(args: readonly string[], spec: FlagSpec): Parsed {
  const all: FlagSpec = { ...GLOBAL_FLAGS, ...spec };
  const flags: Parsed['flags'] = {};
  const positionals: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] as string;
    if (arg === '--') {
      positionals.push(...args.slice(i + 1));
      break;
    }
    if (!arg.startsWith('--')) {
      positionals.push(arg);
      continue;
    }
    const eq = arg.indexOf('=');
    const rawName = arg.slice(2, eq === -1 ? undefined : eq);
    let inline = eq === -1 ? undefined : arg.slice(eq + 1);
    if (SECRET_FLAG.test(rawName)) throw new UsageError(`--${rawName} is not accepted. ${SECRET_HELP}`);
    let negated = false;
    let name = rawName;
    if (!(name in all) && name.startsWith('no-') && all[name.slice(3)] === 'boolean') {
      negated = true;
      name = name.slice(3);
    }
    const kind = all[name];
    if (kind === undefined) throw new UsageError(`Unknown option --${rawName.slice(0, 40)}.`);
    const key = camel(name);
    if (kind === 'boolean') {
      if (inline !== undefined && !['true', 'false'].includes(inline))
        throw new UsageError(`--${name} takes no value (or true/false).`);
      flags[key] = negated ? false : inline !== 'false';
      continue;
    }
    if (inline === undefined) {
      const next = args[i + 1];
      if (next === undefined || (next.startsWith('--') && next !== '--'))
        throw new UsageError(`--${name} needs a value.`);
      inline = next;
      i++;
    }
    if (kind === 'string') flags[key] = inline;
    else if (kind === 'list')
      flags[key] = inline
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
    else {
      const n = Number(inline);
      if (!/^-?\d+$/.test(inline) || !Number.isSafeInteger(n))
        throw new UsageError(`--${name} must be a whole number.`);
      flags[key] = n;
    }
  }
  return { flags, positionals };
}
