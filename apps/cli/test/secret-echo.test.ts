// SPDX-License-Identifier: Apache-2.0
// `--secret-env "$TOKEN"` puts the secret where the name of a variable goes: no command may repeat it.
import { describe, expect, it } from 'vitest';
import { main } from '../src/main.ts';

/** Shaped like a secret that is also a valid variable name, and like one that is not. */
const VALUES = ['mbd_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', 'mb-test-pasted-value'];

const COMMANDS: Array<[string, (value: string) => string[]]> = [
  ['doctor', (v) => ['doctor', '--server', 'https://bridge.example.com/w/harbor/mcp', '--secret-env', v]],
  [
    'keychain',
    (v) => ['keychain', 'store', 'shop', '--url', 'https://harbor-lane.mirakl.net', '--secret-env', v],
  ],
  ['admin', (v) => ['admin', 'credential', 'rotate-secret', 'second', '--remote', '--secret-env', v]],
  [
    'admin, with =',
    (v) => ['admin', 'credential', 'rotate-secret', 'second', '--remote', `--secret-env=${v}`],
  ],
];

describe('--secret-env given the secret itself', () => {
  for (const [name, args] of COMMANDS) {
    it.each(VALUES)(`${name} does not repeat it (%#)`, async (value) => {
      const printed: string[] = [];
      const code = await main(args(value), {
        // The remote target of `admin`, never reached: the secret is read first.
        env: { MB_ADMIN_URL: 'https://bridge.example.com', MB_ADMIN_TOKEN: 'mb-test-admin' },
        out: (t) => printed.push(t),
        err: (t) => printed.push(t),
      });
      expect(code).not.toBe(0);
      expect(printed.join('\n')).toContain('--secret-env');
      expect(printed.join('\n')).not.toContain(value);
    });
  }
});
