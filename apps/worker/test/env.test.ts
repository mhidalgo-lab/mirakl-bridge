// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { parseWorkerEnv, WorkerConfigError } from '../src/env.ts';

const KEY = 'v1:Zm9vYmFyYmF6cXV4cXV1eGNvcmdlZ3JhdWx0Z2FycGx5';
const base = { MB_PUBLIC_URL: 'https://bridge.example.test', MB_MASTER_KEY: KEY };

describe('parseWorkerEnv', () => {
  it('sends output schemas only with MB_OUTPUT_SCHEMAS (ADR-0042)', () => {
    expect(parseWorkerEnv(base).app.outputSchemas).toBe(false);
    expect(parseWorkerEnv({ ...base, MB_OUTPUT_SCHEMAS: true }).app.outputSchemas).toBe(true);
    expect(() => parseWorkerEnv({ ...base, MB_OUTPUT_SCHEMAS: 'maybe' })).toThrow(WorkerConfigError);
  });

  it('keeps MCP Apps views off unless MB_VIEWS is true (ADR-0033)', () => {
    expect(parseWorkerEnv(base).app.views).toBe(false);
    expect(parseWorkerEnv({ ...base, MB_VIEWS: true }).app.views).toBe(true);
    expect(() => parseWorkerEnv({ ...base, MB_VIEWS: 'maybe' })).toThrow(WorkerConfigError);
  });

  it('reads MB_WRITE_CARRIER_DOMAINS and refuses a bad one (ADR-0036)', () => {
    expect(parseWorkerEnv(base).app.writes?.carrierDomains).toEqual([]);
    expect(
      parseWorkerEnv({ ...base, MB_WRITE_CARRIER_DOMAINS: 'carrier.example' }).app.writes?.carrierDomains,
    ).toEqual(['carrier.example']);
    expect(() => parseWorkerEnv({ ...base, MB_WRITE_CARRIER_DOMAINS: 'carrier' })).toThrow(WorkerConfigError);
  });

  it('keeps the public catalogue off unless MB_PUBLIC_CATALOGUE is true (ADR-0032)', () => {
    expect(parseWorkerEnv(base).app.publicCatalogue).toBe(false);
    expect(parseWorkerEnv({ ...base, MB_PUBLIC_CATALOGUE: 'true' }).app.publicCatalogue).toBe(true);
    expect(() => parseWorkerEnv({ ...base, MB_PUBLIC_CATALOGUE: 'maybe' })).toThrow(WorkerConfigError);
  });

  it('reads back-office link templates by role (ADR-0026)', () => {
    expect(parseWorkerEnv(base).app.backofficeLinks).toBeUndefined();
    const value = '{"operator":{"shop":"/s/{shop_id}"}}';
    expect(parseWorkerEnv({ ...base, MB_BACKOFFICE_LINKS: value }).app.backofficeLinks).toEqual({
      operator: { shop: '/s/{shop_id}' },
    });
    expect(() => parseWorkerEnv({ ...base, MB_BACKOFFICE_LINKS: '{}x' })).toThrow(WorkerConfigError);
  });

  it('keeps OAuth for MCP clients off unless MB_OAUTH is true (owner decision 5)', () => {
    expect(parseWorkerEnv(base).app.oauth).toEqual({ enabled: false, clientHosts: [] });
    expect(parseWorkerEnv({ ...base, MB_OAUTH: true }).app.oauth?.enabled).toBe(true);
    expect(() => parseWorkerEnv({ ...base, MB_OAUTH_CLIENT_HOSTS: 'not a host' })).toThrow(WorkerConfigError);
  });

  it('keeps the query cache off unless MB_CACHE is true (ADR-0025)', () => {
    expect(parseWorkerEnv(base).app.cache).toBe(false);
    expect(parseWorkerEnv({ ...base, MB_CACHE: true }).app.cache).toBe(true);
    expect(() => parseWorkerEnv({ ...base, MB_CACHE: 'maybe' })).toThrow(WorkerConfigError);
  });

  it('reads the settings and fills the serve defaults', () => {
    const c = parseWorkerEnv({ ...base, DB: {} as never, OTHER_BINDING: 1 });
    expect(c.app.publicUrl).toBe('https://bridge.example.test');
    expect(c.app.allowPrivateAddresses).toBe(false);
    expect(c.app.rateLimits.perUserPerMinute).toBe(300);
    expect(c.app.auditRetentionDays).toBe(90);
    expect(c.masterKey).toBe(KEY);
    expect(c.logLevel).toBe('info');
  });

  it('reads JSON vars (numbers and booleans) as text', () => {
    const c = parseWorkerEnv({ ...base, MB_CALL_BUDGET: 4, MB_PASS_THROUGH: true });
    expect(c.app.limits.callBudget).toBe(4);
    expect(c.app.passThrough).toBe(true);
  });

  it('refuses serve-only settings with the reason', () => {
    expect(() => parseWorkerEnv({ ...base, MB_DATABASE: '/x.db' })).toThrow(
      /MB_DATABASE is not a Worker setting: .*D1/,
    );
    expect(() => parseWorkerEnv({ ...base, MB_TRUSTED_PROXIES: '10.0.0.1' })).toThrow(/CF-Connecting-IP/);
  });

  it('refuses MCP Tasks, saying why (ADR-0030)', () => {
    expect(() => parseWorkerEnv({ ...base, MB_TASKS: 'true' })).toThrow(
      /MB_TASKS is not a Worker setting: .*30 seconds/,
    );
  });

  it('refuses unknown MB_ names and lists the valid ones', () => {
    expect(() => parseWorkerEnv({ ...base, MB_API_KEY: 'x' })).toThrow(
      /Unknown setting MB_API_KEY\. Valid: MB_MASTER_KEY/,
    );
  });

  it('needs a public URL that is an origin', () => {
    expect(() => parseWorkerEnv({ MB_MASTER_KEY: KEY })).toThrow(/MB_PUBLIC_URL is not set/);
    expect(() => parseWorkerEnv({ ...base, MB_PUBLIC_URL: 'https://x.example.test/path' })).toThrow(
      /without a path/,
    );
  });

  it('keeps the test endpoint to test mode and loopback', () => {
    expect(() => parseWorkerEnv({ ...base, MB_TEST_ENDPOINT: 'http://127.0.0.1:9' })).toThrow(/MB_TEST_MODE/);
    expect(() =>
      parseWorkerEnv({ ...base, MB_TEST_MODE: 'true', MB_TEST_ENDPOINT: 'https://evil.example.test' }),
    ).toThrow(/loopback/);
  });

  it('never puts a value in a message', () => {
    const secretish = 'not-a-number-s3cr3t';
    try {
      parseWorkerEnv({ ...base, MB_CALL_BUDGET: secretish });
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(WorkerConfigError);
      expect(String((e as Error).message)).not.toContain(secretish);
    }
  });

  it('reads the sign-in settings from vars and secrets, and names the missing one of a half-configured provider', () => {
    const c = parseWorkerEnv({
      ...base,
      MB_GOOGLE_CLIENT_ID: 'harbor-lane-panel',
      MB_GOOGLE_CLIENT_SECRET: 'secret-value-123456',
      MB_LOGIN_ALLOW_DOMAINS: 'example.com',
      MB_SESSION_MAX_HOURS: 6,
    });
    expect(c.app.identity?.providers.map((p) => p.kind)).toEqual(['google']);
    expect(c.app.identity?.allowDomains).toEqual(['example.com']);
    expect(c.app.identity?.sessionMaxMs).toBe(6 * 3_600_000);
    expect(parseWorkerEnv(base).app.identity?.providers).toEqual([]);
    let message = '';
    try {
      parseWorkerEnv({ ...base, MB_CF_ACCESS_TEAM: 'harbor-lane' });
    } catch (e) {
      expect(e).toBeInstanceOf(WorkerConfigError);
      message = (e as Error).message;
    }
    expect(message).toMatch(/MB_CF_ACCESS_AUD/);
  });
});
