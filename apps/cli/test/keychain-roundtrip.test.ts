// SPDX-License-Identifier: Apache-2.0
// The real keychain of the machine, with a throwaway item that is always removed. It writes to the user's keychain,
// so it only runs when KEYCHAIN_ROUNDTRIP=1 (CI sets up a throwaway keychain or keyring first).
import { randomBytes } from 'node:crypto';
import { Readable } from 'node:stream';
import { afterAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.ts';
import { Keychain } from '../src/keychain/keychain.ts';
import { cli } from './cli-helpers.ts';

describe.skipIf(process.env['KEYCHAIN_ROUNDTRIP'] !== '1')(`real keychain on ${process.platform}`, () => {
  const keychain = new Keychain();
  const name = `mb-roundtrip-${randomBytes(6).toString('hex')}`;
  const url = 'https://harbor-lane.mirakl.net';
  const env = { MB_URL: url, MB_API_KEY: `keychain:${name}` };

  afterAll(() => {
    keychain.delete(name);
  });

  it('stores, updates, releases to its instance only, and deletes', { timeout: 120_000 }, async () => {
    expect(keychain.read(name)).toBeUndefined();
    for (const secret of [
      `first-${randomBytes(16).toString('hex')}`,
      `second-"'$\`\\;&|%!-${'k'.repeat(600)}`,
    ]) {
      const stored = await cli(['keychain', 'store', name, '--url', url], {}, Readable.from([`${secret}\n`]));
      expect(stored.code, stored.err).toBe(0);
      expect(stored.out + stored.err).not.toContain(secret);
      const config = loadConfig(env);
      if (config.kind !== 'ready') throw new Error('not ready');
      const auth = config.connections[0]?.auth;
      expect(auth?.kind === 'api-key' && auth.secret.reveal()).toBe(secret);
    }
    expect(() => loadConfig({ ...env, MB_URL: 'https://other.mirakl.net' })).toThrow(/another instance/);
    expect((await cli(['keychain', 'delete', name], {})).code).toBe(0);
    expect(keychain.read(name)).toBeUndefined();
    expect((await cli(['keychain', 'delete', name], {})).code).toBe(1);
  });
});
