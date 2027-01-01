// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { ConfigError } from '../src/config.ts';
import { parseListen, parseServeEnv } from '../src/serve/env.ts';

const KEY = 'v1:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const BASE = {
  MB_DATABASE: '/var/lib/bridge.db',
  MB_MASTER_KEY: KEY,
  MB_PUBLIC_URL: 'https://bridge.example.com',
};

const fails = (env: Record<string, string>, mode: 'serve' | 'admin' = 'serve'): string => {
  try {
    parseServeEnv(env, { mode });
  } catch (e) {
    expect(e).toBeInstanceOf(ConfigError);
    return (e as Error).message;
  }
  throw new Error('expected a ConfigError');
};

describe('serve environment', () => {
  it('keeps the public catalogue off unless MB_PUBLIC_CATALOGUE=true (ADR-0032)', () => {
    expect(parseServeEnv(BASE, { mode: 'serve' }).app.publicCatalogue).toBe(false);
    const on = parseServeEnv({ ...BASE, MB_PUBLIC_CATALOGUE: 'true' }, { mode: 'serve' });
    expect(on.app.publicCatalogue).toBe(true);
    expect(fails({ ...BASE, MB_PUBLIC_CATALOGUE: 'maybe' })).toMatch(/MB_PUBLIC_CATALOGUE/);
  });

  it('reads back-office link templates by role (ADR-0026)', () => {
    expect(parseServeEnv(BASE, { mode: 'serve' }).app.backofficeLinks).toBeUndefined();
    const value = '{"seller":{"order":"/s/{order_id}"}}';
    const on = parseServeEnv({ ...BASE, MB_BACKOFFICE_LINKS: value }, { mode: 'serve' });
    expect(on.app.backofficeLinks).toEqual({ seller: { order: '/s/{order_id}' } });
    expect(fails({ ...BASE, MB_BACKOFFICE_LINKS: '{"seller":{"order":"//x/{order_id}"}}' })).toMatch(
      /MB_BACKOFFICE_LINKS\.seller\.order/,
    );
  });

  it('keeps OAuth for MCP clients off unless MB_OAUTH=true (owner decision 5)', () => {
    expect(parseServeEnv(BASE, { mode: 'serve' }).app.oauth).toEqual({ enabled: false, clientHosts: [] });
    const on = parseServeEnv(
      { ...BASE, MB_OAUTH: 'true', MB_OAUTH_CLIENT_HOSTS: 'Example.com, *.example.org' },
      { mode: 'serve' },
    );
    expect(on.app.oauth).toEqual({ enabled: true, clientHosts: ['example.com', '*.example.org'] });
    expect(fails({ ...BASE, MB_OAUTH: 'maybe' })).toMatch(/MB_OAUTH/);
    expect(fails({ ...BASE, MB_OAUTH_CLIENT_HOSTS: '*.com' })).toMatch(/MB_OAUTH_CLIENT_HOSTS/);
  });

  it('keeps the query cache off unless MB_CACHE=true (ADR-0025)', () => {
    expect(parseServeEnv(BASE, { mode: 'serve' }).app.cache).toBe(false);
    expect(parseServeEnv({ ...BASE, MB_CACHE: 'true' }, { mode: 'serve' }).app.cache).toBe(true);
    expect(fails({ ...BASE, MB_CACHE: 'maybe' })).toMatch(/MB_CACHE/);
  });

  it('reads MB_WRITE_CARRIER_DOMAINS and refuses to start on a bad one (ADR-0036)', () => {
    expect(parseServeEnv(BASE, { mode: 'serve' }).app.writes?.carrierDomains).toEqual([]);
    const on = parseServeEnv({ ...BASE, MB_WRITE_CARRIER_DOMAINS: 'carrier.example' }, { mode: 'serve' });
    expect(on.app.writes?.carrierDomains).toEqual(['carrier.example']);
    expect(fails({ ...BASE, MB_WRITE_CARRIER_DOMAINS: 'https://carrier.example' })).toMatch(
      /MB_WRITE_CARRIER_DOMAINS/,
    );
  });

  it('sends output schemas only with MB_OUTPUT_SCHEMAS=true (ADR-0042)', () => {
    expect(parseServeEnv(BASE, { mode: 'serve' }).app.outputSchemas).toBe(false);
    expect(parseServeEnv({ ...BASE, MB_OUTPUT_SCHEMAS: 'true' }, { mode: 'serve' }).app.outputSchemas).toBe(
      true,
    );
    expect(fails({ ...BASE, MB_OUTPUT_SCHEMAS: 'maybe' })).toMatch(/MB_OUTPUT_SCHEMAS/);
  });

  it('keeps MCP Apps views off unless MB_VIEWS=true (ADR-0033)', () => {
    expect(parseServeEnv(BASE, { mode: 'serve' }).app.views).toBe(false);
    expect(parseServeEnv({ ...BASE, MB_VIEWS: 'true' }, { mode: 'serve' }).app.views).toBe(true);
    expect(fails({ ...BASE, MB_VIEWS: 'maybe' })).toMatch(/MB_VIEWS/);
  });

  it('reads the ADR-0018 settings with their defaults', () => {
    const c = parseServeEnv(BASE, { mode: 'serve' });
    expect(c.database).toBe('/var/lib/bridge.db');
    expect(c.listen).toEqual({ host: '127.0.0.1', port: 8787 });
    expect(c.app.publicUrl).toBe('https://bridge.example.com');
    expect(c.app.auditRetentionDays).toBe(90);
    expect(c.app.passThrough).toBe(false);
    expect(c.app.testMode).toBe(false);
    expect(c.app.allowPrivateAddresses).toBe(false);
    expect(c.app.allowedInstanceDomains).toEqual([]);
    expect(c.endpointOverride).toBeUndefined();
  });

  it('reads every optional setting', () => {
    const c = parseServeEnv(
      {
        ...BASE,
        MB_LISTEN: '0.0.0.0:9000',
        MB_MASTER_KEY_PREVIOUS: `v0:${KEY.slice(3)}`,
        MB_ALLOWED_INSTANCE_DOMAINS: 'Shop.Example.com, other.example.org',
        MB_ALLOW_PRIVATE_ADDRESSES: 'true',
        MB_AUDIT_RETENTION_DAYS: '30',
        MB_PASS_THROUGH: 'yes',
        MB_TEST_MODE: 'true',
        MB_TEST_ENDPOINT: 'http://127.0.0.1:9999',
        MB_CALL_BUDGET: '5',
        MB_LOG_LEVEL: 'debug',
      },
      { mode: 'serve' },
    );
    expect(c.listen).toEqual({ host: '0.0.0.0', port: 9000 });
    expect(c.app.allowedInstanceDomains).toEqual(['shop.example.com', 'other.example.org']);
    expect(c.app.allowPrivateAddresses && c.app.passThrough && c.app.testMode).toBe(true);
    expect(c.app.auditRetentionDays).toBe(30);
    expect(c.app.limits.callBudget).toBe(5);
    expect(c.endpointOverride).toBe('http://127.0.0.1:9999');
    expect(c.logLevel).toBe('debug');
  });

  it('requires MB_DATABASE and, for serve, MB_PUBLIC_URL', () => {
    expect(fails({ MB_MASTER_KEY: KEY, MB_PUBLIC_URL: 'https://x.example.com' })).toMatch(
      /MB_DATABASE is not set/,
    );
    expect(fails({ MB_DATABASE: 'x.db', MB_MASTER_KEY: KEY })).toMatch(/MB_PUBLIC_URL is not set/);
    expect(parseServeEnv({ MB_DATABASE: 'x.db' }, { mode: 'admin' }).app.publicUrl).toBe(
      'http://127.0.0.1:8787',
    );
  });

  it('refuses unknown MB_ names; stdio names are not serve names; live-suite names are ignored', () => {
    expect(fails({ ...BASE, MB_URL: 'https://x.mirakl.net' })).toMatch(
      /Unknown setting MB_URL\. Valid: MB_DATABASE/,
    );
    expect(fails({ ...BASE, MB_API_KEY: 'x' })).toMatch(/Unknown setting MB_API_KEY/);
    expect(fails({ ...BASE, MB_ADMIN_URL: 'https://x' })).toMatch(/Unknown setting MB_ADMIN_URL/);
    expect(fails({ ...BASE, MB_TYPO: '1' })).toMatch(/Unknown setting MB_TYPO/);
    expect(() =>
      parseServeEnv({ ...BASE, MB_LIVE_URL: 'x', MB_DENYLIST: 'x' }, { mode: 'serve' }),
    ).not.toThrow();
    expect(() =>
      parseServeEnv(
        { MB_DATABASE: 'x.db', MB_ADMIN_URL: 'https://x', MB_ADMIN_TOKEN: 't' },
        { mode: 'admin' },
      ),
    ).not.toThrow();
  });

  it('validates values and never echoes the key in a message', () => {
    expect(fails({ ...BASE, MB_PUBLIC_URL: 'ftp://x' })).toMatch(/MB_PUBLIC_URL must start with https/);
    expect(fails({ ...BASE, MB_PUBLIC_URL: 'https://x.example.com/path' })).toMatch(/without a path/);
    expect(fails({ ...BASE, MB_PUBLIC_URL: 'https://user:pw@x.example.com' })).toMatch(/credentials/);
    expect(fails({ ...BASE, MB_PUBLIC_URL: 'nonsense' })).toMatch(/absolute URL/);
    expect(fails({ ...BASE, MB_LISTEN: 'nope' })).toMatch(/MB_LISTEN/);
    expect(fails({ ...BASE, MB_LISTEN: '127.0.0.1:99999' })).toMatch(/MB_LISTEN/);
    expect(fails({ ...BASE, MB_AUDIT_RETENTION_DAYS: '0' })).toMatch(/MB_AUDIT_RETENTION_DAYS/);
    expect(fails({ ...BASE, MB_ALLOWED_INSTANCE_DOMAINS: 'not a domain' })).toMatch(
      /MB_ALLOWED_INSTANCE_DOMAINS/,
    );
    expect(fails({ ...BASE, MB_PASS_THROUGH: 'maybe' })).toMatch(/MB_PASS_THROUGH must be true or false/);
    expect(fails({ ...BASE, MB_TEST_ENDPOINT: 'http://127.0.0.1:1' })).toMatch(
      /MB_TEST_ENDPOINT only works together with MB_TEST_MODE/,
    );
    expect(fails({ ...BASE, MB_TEST_MODE: 'true', MB_TEST_ENDPOINT: 'https://evil.example.com' })).toMatch(
      /loopback/,
    );
    for (const env of [
      { ...BASE, MB_LISTEN: 'nope' },
      { ...BASE, MB_TYPO: '1' },
    ])
      expect(fails(env)).not.toContain(KEY.slice(3));
  });

  it('parses listen addresses', () => {
    expect(parseListen('8080')).toEqual({ host: '127.0.0.1', port: 8080 });
    expect(parseListen(':8080')).toEqual({ host: '127.0.0.1', port: 8080 });
    expect(parseListen('[::1]:8787')).toEqual({ host: '::1', port: 8787 });
    expect(parseListen('localhost:0')).toEqual({ host: 'localhost', port: 0 });
  });
});

describe('sign-in settings (ADR-0022)', () => {
  it('has no provider and the default session limits when nothing is set', () => {
    const c = parseServeEnv(BASE, { mode: 'serve' });
    expect(c.app.identity?.providers).toEqual([]);
    expect(c.app.identity?.sessionIdleMs).toBe(30 * 60_000);
    expect(c.app.identity?.sessionMaxMs).toBe(12 * 3_600_000);
  });

  it('reads the providers, the domain allow-list and the session limits', () => {
    const c = parseServeEnv(
      {
        ...BASE,
        MB_GOOGLE_CLIENT_ID: 'harbor-lane-panel',
        MB_GOOGLE_CLIENT_SECRET: 'secret-value-123456',
        MB_OIDC_ISSUER: 'https://login.example.com',
        MB_OIDC_CLIENT_ID: 'harbor-lane-panel',
        MB_OIDC_CLIENT_SECRET: 'secret-value-123456',
        MB_LOGIN_ALLOW_DOMAINS: 'Example.com, example.org',
        MB_SESSION_IDLE_MINUTES: '15',
        MB_SESSION_MAX_HOURS: '8',
      },
      { mode: 'serve' },
    );
    expect(c.app.identity?.providers.map((p) => p.kind)).toEqual(['google', 'oidc']);
    expect(c.app.identity?.allowDomains).toEqual(['example.com', 'example.org']);
    expect(c.app.identity?.sessionIdleMs).toBe(15 * 60_000);
    expect(c.app.identity?.sessionMaxMs).toBe(8 * 3_600_000);
  });

  it('names the missing variable of a half-configured provider, never a value', () => {
    const message = fails({ ...BASE, MB_GITHUB_CLIENT_ID: 'harbor-lane-panel' });
    expect(message).toMatch(/MB_GITHUB_CLIENT_SECRET/);
    expect(message).not.toContain('harbor-lane-panel');
    expect(
      fails({
        ...BASE,
        MB_OIDC_ISSUER: 'http://127.0.0.1:9100',
        MB_OIDC_CLIENT_ID: 'a',
        MB_OIDC_CLIENT_SECRET: 'b',
      }),
    ).toMatch(/MB_OIDC_ISSUER/);
  });

  it('allows a loopback http issuer only in test mode', () => {
    const oidc = {
      ...BASE,
      MB_OIDC_ISSUER: 'http://127.0.0.1:9100',
      MB_OIDC_CLIENT_ID: 'harbor-lane-panel',
      MB_OIDC_CLIENT_SECRET: 'secret-value-123456',
    };
    expect(() => parseServeEnv({ ...oidc, MB_TEST_MODE: 'true' }, { mode: 'serve' })).not.toThrow();
  });

  it('does not read them for the local admin commands, which still accept the names', () => {
    const c = parseServeEnv({ ...BASE, MB_GITHUB_CLIENT_ID: 'only-half' }, { mode: 'admin' });
    expect(c.app.identity).toBeUndefined();
  });
});
