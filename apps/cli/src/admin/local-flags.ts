// SPDX-License-Identifier: Apache-2.0
// The flags of the `admin` commands that are not in the command table (they work on the database itself, not through
// the admin API). One registry: the parsers use it, and the public-contract snapshot reads it (ADR-0035).
import type { FlagSpec } from './args.ts';

const PASSPHRASE_FLAGS: FlagSpec = { 'passphrase-stdin': 'boolean', 'passphrase-env': 'string' };

export const LOCAL_COMMAND_FLAGS = {
  init: { name: 'string', email: 'string', 'token-only': 'boolean' },
  'setup-code': { 'ttl-minutes': 'string' },
  'key generate': { version: 'number' },
  'key rotate': {},
  'config export': { out: 'string', 'include-secrets': 'boolean', force: 'boolean', ...PASSPHRASE_FLAGS },
  'config import': {
    in: 'string',
    apply: 'boolean',
    update: 'boolean',
    'allow-switches': 'boolean',
    'allow-wider-access': 'boolean',
    ...PASSPHRASE_FLAGS,
  },
  export: { out: 'string', 'skip-audit': 'boolean', force: 'boolean' },
  'import-sql': {
    in: 'string',
    out: 'string',
    'target-key-file': 'string',
    'max-age-hours': 'number',
    force: 'boolean',
  },
} as const satisfies Record<string, FlagSpec>;
