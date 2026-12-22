// SPDX-License-Identifier: Apache-2.0
// Setup mode (ADR-0034): an address without a credential serves the setup tool; other mistakes still fail.
import { describe, expect, it } from 'vitest';
import { ConfigError, loadConfig } from '../src/config.ts';
import { main, stdioConfig } from '../src/main.ts';

const url = 'https://harbor-lane.mirakl.net';

describe('stdio without a credential', () => {
  it('is setup mode, with the plugin’s empty key too', () => {
    expect(stdioConfig({ MB_URL: url })).toEqual({ kind: 'setup', logLevel: 'info' });
    expect(stdioConfig({ MB_URL: url, MB_ROLE: 'seller', MB_API_KEY: '', MB_LOG_LEVEL: 'error' })).toEqual({
      kind: 'setup',
      logLevel: 'error',
    });
  });

  it('keeps every other mistake fatal', () => {
    expect(() => stdioConfig({ MB_URL: url, MB_API_KEY: 'a', MB_TOKEN: 'b' })).toThrow(ConfigError);
    expect(() => stdioConfig({ MB_URL: url, MB_OAUTH_CLIENT_ID: 'id' })).toThrow(ConfigError);
    expect(() => stdioConfig({ MB_URL: url, MB_APIKEY: 'typo' })).toThrow(/Unknown setting/);
    expect(() => loadConfig({ MB_URL: url })).toThrow(/no credential/);
  });

  it('leaves doctor as it was', async () => {
    const err: string[] = [];
    const code = await main(['doctor'], { env: { MB_URL: url }, out: () => {}, err: (t) => err.push(t) });
    expect(code).toBe(1);
    expect(err.join()).toContain('Configuration error: MB_URL is set but no credential is');
  });
});
