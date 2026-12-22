// SPDX-License-Identifier: Apache-2.0
// The three OS tools as an in-memory command runner, with every request recorded.
import { Keychain } from '../src/keychain/keychain.ts';
import type { CommandRequest, CommandResult } from '../src/keychain/runner.ts';

export const PLATFORMS = ['darwin', 'linux', 'win32'] as const;
export type Platform = (typeof PLATFORMS)[number];

export interface FakeKeychain {
  readonly keychain: Keychain;
  readonly items: Map<string, string>;
  readonly calls: CommandRequest[];
  /** When set, every command answers this. */
  answer: Partial<CommandResult> | undefined;
}

export const PARENT_ENV = {
  HOME: '/home/casey',
  USER: 'casey',
  DBUS_SESSION_BUS_ADDRESS: 'unix:path=/tmp/bus',
  SystemRoot: 'C:\\Windows',
  TEMP: 'C:\\Temp',
  PATH: '/tmp/planted',
  MB_API_KEY: 'parent-env-secret-0001',
  MB_MASTER_KEY: 'parent-env-secret-0002',
  OTHER_TOKEN: 'parent-env-secret-0003',
};

const ok = (stdout = ''): CommandResult => ({ status: 0, stdout, stderr: '' });
const exit = (status: number, stderr = ''): CommandResult => ({ status, stdout: '', stderr });

function emulate(platform: Platform, items: Map<string, string>, r: CommandRequest): CommandResult {
  if (platform === 'darwin') {
    const account = r.args[r.args.indexOf('-a') + 1] as string;
    if (r.args[0] === '-i') {
      const m = /^add-generic-password -U -s mirakl-bridge -a (\S+) -w (\S+)\n$/.exec(r.input);
      if (!m) return exit(2);
      items.set(m[1] as string, m[2] as string);
      return ok();
    }
    const value = items.get(account);
    if (value === undefined) return exit(44, 'security: could not be found');
    if (r.args[0] === 'delete-generic-password') items.delete(account);
    return ok(`${value}\n`);
  }
  if (platform === 'linux') {
    const account = r.args.at(-1) as string;
    if (r.args[0] === 'store') {
      items.set(account, r.input);
      return ok();
    }
    const value = items.get(account);
    // The real tool's `search` succeeds with no output when nothing matches.
    if (r.args[0] === 'search') return ok(value === undefined ? '' : '[/1]\n');
    if (r.args[0] === 'clear') items.delete(account);
    return value === undefined ? exit(1) : ok(value);
  }
  const [operation, target, value] = r.input.split('\n') as [string, string, string];
  const name = target.replace(/^mirakl-bridge:/, '');
  if (operation === 'set') {
    items.set(name, value);
    return ok();
  }
  const stored = items.get(name);
  if (stored === undefined) return exit(2);
  if (operation === 'delete') items.delete(name);
  return ok(operation === 'get' ? stored : '');
}

export function fakeKeychain(
  platform: Platform,
  options: { env?: Record<string, string | undefined>; exists?: (path: string) => boolean } = {},
): FakeKeychain {
  const items = new Map<string, string>();
  const calls: CommandRequest[] = [];
  const fake: FakeKeychain = {
    items,
    calls,
    answer: undefined,
    keychain: new Keychain({
      platform,
      env: options.env ?? PARENT_ENV,
      exists: options.exists ?? (() => true),
      uid: 1000,
      run: (request) => {
        calls.push(request);
        return fake.answer === undefined
          ? emulate(platform, items, request)
          : { status: 0, stdout: '', stderr: '', ...fake.answer };
      },
    }),
  };
  return fake;
}
