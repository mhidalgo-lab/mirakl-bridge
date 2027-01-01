// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { ConfigError, loadConfig, parseConfigFile } from '../src/config.ts';
import { selectTools, selectToolsAndHidden } from '../src/stdio.ts';

const SELLER = { MB_URL: 'https://harbor-lane.mirakl.net', MB_API_KEY: 'mb-test-shop-key-0001' };
const OPERATOR = { MB_URL: 'https://harbor-lane.mirakl.net', MB_TOKEN: 'mb-test-operator-token-0001' };

const ready = (c: ReturnType<typeof loadConfig>) => {
  if (c.kind !== 'ready') throw new Error('expected ready');
  return c;
};

describe('loadConfig (env)', () => {
  it('builds one seller connection from an API key', () => {
    const c = ready(loadConfig(SELLER));
    expect(c.connections[0]).toMatchObject({
      name: 'default',
      apiBase: 'https://harbor-lane.mirakl.net/api',
      role: 'seller',
      auth: { kind: 'api-key' },
    });
    expect(JSON.stringify(c)).not.toContain(SELLER.MB_API_KEY);
  });

  it('builds an operator connection from a token or an OAuth client', () => {
    expect(ready(loadConfig(OPERATOR)).connections[0]).toMatchObject({
      role: 'operator',
      auth: { kind: 'bearer' },
    });
    const o = ready(
      loadConfig({
        MB_URL: 'https://harbor-lane.mirakl.net/api',
        MB_OAUTH_CLIENT_ID: 'client-1',
        MB_OAUTH_CLIENT_SECRET: 'secret-1',
      }),
    );
    expect(o.connections[0]).toMatchObject({
      role: 'operator',
      auth: { kind: 'oauth2', clientId: 'client-1', tokenUrl: 'https://auth.mirakl.net/oauth/token' },
    });
    expect(ready(loadConfig({ ...SELLER, MB_ROLE: 'operator' })).connections[0]?.role).toBe('operator');
  });

  it('takes back-office link templates for the connection role from MB_BACKOFFICE_LINKS (ADR-0026)', () => {
    expect(ready(loadConfig(SELLER)).connections[0]?.backofficeLinks).toBeUndefined();
    const MB_BACKOFFICE_LINKS = '{"seller":{"order":"/s/{order_id}"},"operator":{"order":"/o/{order_id}"}}';
    for (const [env, path] of [
      [SELLER, '/s/{order_id}'],
      [OPERATOR, '/o/{order_id}'],
    ] as const)
      expect(ready(loadConfig({ ...env, MB_BACKOFFICE_LINKS })).connections[0]?.backofficeLinks).toEqual({
        order: path,
      });
    expect(() =>
      loadConfig({ ...SELLER, MB_BACKOFFICE_LINKS: '{"seller":{"order":"https://x.example/{order_id}"}}' }),
    ).toThrow(/MB_BACKOFFICE_LINKS\.seller\.order/);
  });

  it('takes backofficeLinks per connection in MB_CONFIG and refuses the variable there (ADR-0026)', () => {
    const env = { SHOP_KEY: 'mb-test-shop-key-0001' };
    const file = (template: string) =>
      [
        'connections:',
        '  shop:',
        '    url: https://harbor-lane.mirakl.net',
        '    apiKey: ${SHOP_KEY}',
        '    backofficeLinks:',
        `      offer: "${template}"`,
      ].join('\n');
    expect(parseConfigFile(file('/f/{offer_id}'), env).connections[0]?.backofficeLinks).toEqual({
      offer: '/f/{offer_id}',
    });
    expect(() => parseConfigFile(file('//evil.example/{offer_id}'), env)).toThrow(
      /connections\.shop\.backofficeLinks\.offer/,
    );
    expect(() =>
      loadConfig({ MB_CONFIG: '/nowhere.yaml', MB_BACKOFFICE_LINKS: '{}' }, () => file('/f/{offer_id}')),
    ).toThrow(/MB_BACKOFFICE_LINKS would be ignored/);
  });

  it('keeps customer data off unless MB_CUSTOMER_DATA turns it on', () => {
    expect(ready(loadConfig(SELLER)).connections[0]?.customerData).toBeUndefined();
    expect(ready(loadConfig({ ...SELLER, MB_CUSTOMER_DATA: 'true' })).connections[0]?.customerData).toBe(
      true,
    );
    expect(
      ready(loadConfig({ ...SELLER, MB_CUSTOMER_DATA: 'false' })).connections[0]?.customerData,
    ).toBeUndefined();
    expect(() => loadConfig({ ...SELLER, MB_CUSTOMER_DATA: 'maybe' })).toThrow(/true or false/);
  });

  it('keeps the accounting group off unless a connection turns it on (ADR-0017)', () => {
    const off = ready(loadConfig(SELLER));
    expect(off.connections[0]?.accounting).toBeUndefined();
    expect(off.groups).not.toContain('accounting');
    expect(off.groups).toContain('messages');
    const on = ready(loadConfig({ ...SELLER, MB_ACCOUNTING: 'true' }));
    expect(on.connections[0]?.accounting).toBe(true);
    expect(on.groups).toContain('accounting');
    expect(ready(loadConfig({ ...SELLER, MB_ACCOUNTING: 'true', MB_GROUPS: 'core,orders' })).groups).toEqual([
      'core',
      'orders',
    ]);
    expect(() => loadConfig({ ...SELLER, MB_GROUPS: 'core,accounting' })).toThrow(/no connection turns/);
  });

  it('keeps MCP Tasks off unless MB_TASKS is true (ADR-0030)', () => {
    expect(ready(loadConfig({ ...SELLER })).tasks).toBeUndefined();
    expect(ready(loadConfig({ ...SELLER, MB_TASKS: 'false' })).tasks).toBeUndefined();
    expect(ready(loadConfig({ ...SELLER, MB_TASKS: 'true' })).tasks).toBe(true);
    expect(() => loadConfig({ ...SELLER, MB_TASKS: 'maybe' })).toThrow(/MB_TASKS must be true or false/);
  });

  it('keeps the query cache off unless MB_CACHE is true (ADR-0025)', () => {
    expect(ready(loadConfig(SELLER)).cache).toBe(false);
    expect(ready(loadConfig({ ...SELLER, MB_CACHE: 'true' })).cache).toBe(true);
    expect(() => loadConfig({ ...SELLER, MB_CACHE: 'maybe' })).toThrow(/MB_CACHE/);
  });

  it('keeps writes off by default and needs MB_WRITES_EXPERIMENTAL to turn them on (ADR-0024)', () => {
    const off = ready(loadConfig(SELLER));
    expect(off.connections[0]?.writes).toBeUndefined();
    expect(off.groups).not.toContain('writes');
    expect(off.writes).toBeUndefined();
    expect(selectTools(off).map((t) => t.name)).not.toContain('confirm_order_shipment');
    expect(() => loadConfig({ ...SELLER, MB_WRITES: 'true' })).toThrow(/MB_WRITES_EXPERIMENTAL=true/);
    expect(() => loadConfig({ ...SELLER, MB_WRITES: 'true', MB_WRITES_EXPERIMENTAL: 'false' })).toThrow(
      /unverified/,
    );
    // The deployment switch alone turns nothing on.
    expect(ready(loadConfig({ ...SELLER, MB_WRITES_EXPERIMENTAL: 'true' })).connections[0]?.writes).toBe(
      undefined,
    );
    const on = ready(loadConfig({ ...SELLER, MB_WRITES: 'true', MB_WRITES_EXPERIMENTAL: 'true' }));
    expect(on.connections[0]?.writes).toBe(true);
    expect(on.groups).toContain('writes');
    expect(on.writes).toEqual({ dailyLimit: 20, priceChangePct: 20, carrierDomains: [] });
    expect(selectTools(on).map((t) => t.name)).toContain('confirm_order_shipment');
  });

  it('sends output schemas only with MB_OUTPUT_SCHEMAS=true (ADR-0042)', () => {
    expect(ready(loadConfig(SELLER)).outputSchemas).toBeUndefined();
    expect(ready(loadConfig({ ...SELLER, MB_OUTPUT_SCHEMAS: 'true' })).outputSchemas).toBe(true);
    expect(() => loadConfig({ ...SELLER, MB_OUTPUT_SCHEMAS: 'maybe' })).toThrow(
      /MB_OUTPUT_SCHEMAS must be true or false/,
    );
  });

  it('keeps MCP Apps views off unless MB_VIEWS=true (ADR-0033)', () => {
    expect(ready(loadConfig(SELLER)).views).toBeUndefined();
    expect(ready(loadConfig({ ...SELLER, MB_VIEWS: 'false' })).views).toBeUndefined();
    expect(ready(loadConfig({ ...SELLER, MB_VIEWS: 'true' })).views).toBe(true);
    expect(() => loadConfig({ ...SELLER, MB_VIEWS: 'maybe' })).toThrow(/MB_VIEWS must be true or false/);
  });

  it('validates MB_WRITE_LIMIT and MB_WRITE_PRICE_CHANGE_PCT', () => {
    const w = { ...SELLER, MB_WRITES: 'true', MB_WRITES_EXPERIMENTAL: 'true' };
    expect(ready(loadConfig({ ...w, MB_WRITE_LIMIT: '5', MB_WRITE_PRICE_CHANGE_PCT: '50' })).writes).toEqual({
      dailyLimit: 5,
      priceChangePct: 50,
      carrierDomains: [],
    });
    for (const bad of ['0', '201', '1.5', 'many']) {
      expect(() => loadConfig({ ...w, MB_WRITE_LIMIT: bad })).toThrow(
        /MB_WRITE_LIMIT must be an integer from 1 to 200/,
      );
    }
    for (const bad of ['0', '51', 'x']) {
      expect(() => loadConfig({ ...w, MB_WRITE_PRICE_CHANGE_PCT: bad })).toThrow(
        /MB_WRITE_PRICE_CHANGE_PCT must be an integer from 1 to 50/,
      );
    }
  });

  it('reads MB_WRITE_CARRIER_DOMAINS and stops on anything else than domain names (ADR-0036)', () => {
    const w = { ...SELLER, MB_WRITES: 'true', MB_WRITES_EXPERIMENTAL: 'true' };
    const on = ready(loadConfig({ ...w, MB_WRITE_CARRIER_DOMAINS: ' Carrier.example, parcels.example ' }));
    expect(on.writes?.carrierDomains).toEqual(['carrier.example', 'parcels.example']);
    for (const bad of [
      'https://carrier.example',
      '*.carrier.example',
      'example',
      '10.0.0.1',
      'a.example/x',
      ',',
    ]) {
      expect(() => loadConfig({ ...w, MB_WRITE_CARRIER_DOMAINS: bad }), bad).toThrow(
        /MB_WRITE_CARRIER_DOMAINS/,
      );
      // Also when no connection has writes on: a mistake never waits for the day they are turned on.
      expect(() => loadConfig({ ...SELLER, MB_WRITE_CARRIER_DOMAINS: bad }), bad).toThrow(ConfigError);
    }
  });

  it('refuses to list writes in MB_GROUPS and points at the switches', () => {
    const w = { ...SELLER, MB_WRITES: 'true', MB_WRITES_EXPERIMENTAL: 'true' };
    expect(() => loadConfig({ ...w, MB_GROUPS: 'core,writes' })).toThrow(/MB_WRITES.*MB_WRITES_EXPERIMENTAL/);
    expect(() => loadConfig({ ...SELLER, MB_GROUPS: 'core,writes' })).toThrow(/MB_WRITES/);
    expect(ready(loadConfig({ ...w, MB_GROUPS: 'core,orders' })).groups).toEqual([
      'core',
      'orders',
      'writes',
    ]);
  });

  it('starts in setup mode without an instance', () => {
    expect(loadConfig({}).kind).toBe('setup');
  });

  it('needs exactly one credential', () => {
    expect(() => loadConfig({ MB_URL: SELLER.MB_URL })).toThrow(/no credential/);
    expect(() => loadConfig({ ...SELLER, MB_TOKEN: 'x' })).toThrow(/only one credential/);
    expect(() => loadConfig({ MB_URL: SELLER.MB_URL, MB_OAUTH_CLIENT_ID: 'c' })).toThrow(/both/);
  });

  it('rejects unknown MB_ names, but ignores the live-suite names', () => {
    expect(() => loadConfig({ ...SELLER, MB_SHOPID: '1' })).toThrow(/Unknown setting MB_SHOPID/);
    expect(loadConfig({ ...SELLER, MB_LIVE_URL: 'x' }).kind).toBe('ready');
  });

  it('validates values', () => {
    expect(() => loadConfig({ ...SELLER, MB_URL: 'http://harbor-lane.mirakl.net' })).toThrow(/https/);
    expect(() => loadConfig({ ...SELLER, MB_ROLE: 'admin' })).toThrow(/operator, seller/);
    expect(() => loadConfig({ ...SELLER, MB_SHOP_ID: 'abc' })).toThrow(/shop id/);
    expect(() => loadConfig({ ...OPERATOR, MB_SHOP_ID: '2001' })).toThrow(/seller/);
    expect(() => loadConfig({ ...SELLER, MB_CALL_BUDGET: '1000' })).toThrow(/MB_CALL_BUDGET/);
    expect(() =>
      loadConfig({
        ...OPERATOR,
        MB_TOKEN: undefined,
        MB_OAUTH_CLIENT_ID: 'c',
        MB_OAUTH_CLIENT_SECRET: 's',
        MB_OAUTH_TOKEN_URL: 'https://auth.example.com/oauth/token',
      }),
    ).toThrow('the OAuth token URL must be on a mirakl.net host');
  });

  it('allows a test endpoint on loopback only', () => {
    expect(() => loadConfig({ ...SELLER, MB_TEST_ENDPOINT: 'https://evil.example' })).toThrow(/loopback/);
    const c = ready(loadConfig({ ...SELLER, MB_TEST_ENDPOINT: 'http://127.0.0.1:9999' }));
    expect(c.endpointOverride).toBe('http://127.0.0.1:9999');
  });

  it('selects tools by allowlist, group and role, refusing unknown names', () => {
    const c = ready(loadConfig({ ...OPERATOR, MB_TOOLS: 'whoami,search_orders' }));
    expect(selectTools(c).map((t) => t.name)).toEqual(['whoami', 'search_orders']);
    expect(() => selectTools({ ...c, tools: ['nope'] })).toThrow(ConfigError);
    const g = ready(loadConfig({ ...OPERATOR, MB_GROUPS: 'core,orders' }));
    expect(
      selectTools(g)
        .map((t) => t.group)
        .every((x) => x === 'core' || x === 'orders'),
    ).toBe(true);
    expect(() => loadConfig({ ...OPERATOR, MB_GROUPS: 'writes' })).toThrow(/MB_WRITES/);
    expect(selectTools(ready(loadConfig(SELLER))).map((t) => t.name)).not.toContain('list_shops');
    expect(selectTools(ready(loadConfig(OPERATOR))).map((t) => t.name)).toContain('list_shops');
  });

  it('hides tools above the call budget', () => {
    const c = ready(loadConfig({ ...OPERATOR, MB_CALL_BUDGET: '1' }));
    expect(selectTools(c).map((t) => t.name)).not.toContain('diagnose_order');
  });
});

describe('call budget and OAuth', () => {
  const OAUTH = {
    MB_URL: 'https://harbor-lane.mirakl.net',
    MB_OAUTH_CLIENT_ID: 'client-1',
    MB_OAUTH_CLIENT_SECRET: 'secret-0001',
    MB_CALL_BUDGET: '5',
  };

  it('keeps one request of the budget for the token exchange when a connection uses OAuth2', () => {
    const plain = selectToolsAndHidden(ready(loadConfig({ ...OPERATOR, MB_CALL_BUDGET: '5' })));
    const oauth = selectToolsAndHidden(ready(loadConfig(OAUTH)));
    // get_order costs 5: offered with a token, hidden when one request stays back for the exchange.
    expect(plain.tools.map((t) => t.name)).toContain('get_order');
    expect(plain.budgetReason).toBeUndefined();
    expect(oauth.tools.map((t) => t.name)).not.toContain('get_order');
    expect(oauth.hidden).toContain('get_order');
    expect(Math.max(...oauth.tools.map((t) => t.cost))).toBeLessThanOrEqual(4);
    expect(oauth.budgetReason).toBe(
      'one request of every call is kept for the OAuth token exchange, so tools may cost at most 4',
    );
  });
});

describe('parseConfigFile', () => {
  const env = { MB_SHOP_A_KEY: 'shop-a-key-0001', MB_OPS_SECRET: 'ops-secret-0001' };
  const yaml = `
connections:
  ops:
    url: https://harbor-lane.mirakl.net
    oauth:
      clientId: harbor-ops
      clientSecret: \${MB_OPS_SECRET}
  shop-a:
    url: https://harbor-lane.mirakl.net
    apiKey: \${MB_SHOP_A_KEY}
    shopId: 2001
    locale: en_US
defaultConnection: ops
`;

  it('reads named connections with env references', () => {
    const f = parseConfigFile(yaml, env);
    expect(f.connections.map((c) => [c.name, c.role, c.auth.kind])).toEqual([
      ['ops', 'operator', 'oauth2'],
      ['shop-a', 'seller', 'api-key'],
    ]);
    const shop = f.connections[1];
    expect(shop?.auth.kind === 'api-key' && shop.auth.secret.reveal()).toBe(env.MB_SHOP_A_KEY);
    expect(shop?.shopId).toBe(2001);
  });

  it('refuses a literal secret, unknown keys, two credentials and missing references', () => {
    // biome-ignore lint/suspicious/noTemplateCurlyInString: a YAML environment reference.
    expect(() => parseConfigFile(yaml.replace('${MB_SHOP_A_KEY}', 'literal-key-123'), env)).toThrow(
      /environment reference/,
    );
    expect(() => parseConfigFile(`${yaml}\nextra: 1`, env)).toThrow(/unknown key/);
    expect(() => parseConfigFile(yaml, {})).toThrow(/not set/);
    const twoCredentials = yaml.replace('    shopId: 2001', `    token: $\{MB_OPS_SECRET}`);
    expect(() => parseConfigFile(twoCredentials, env)).toThrow(/exactly one/);
  });

  it('turns customer data on per connection only', () => {
    const f = parseConfigFile(
      yaml.replace('    locale: en_US', '    locale: en_US\n    customerData: true'),
      env,
    );
    expect(f.connections.map((c) => [c.name, c.customerData === true])).toEqual([
      ['ops', false],
      ['shop-a', true],
    ]);
    expect(() => loadConfig({ ...env, MB_CONFIG: '/x.yaml', MB_CUSTOMER_DATA: 'true' }, () => yaml)).toThrow(
      /would be ignored/,
    );
  });

  it('turns writes on per connection, and only with MB_WRITES_EXPERIMENTAL', () => {
    const withWrites = yaml.replace('    locale: en_US', '    locale: en_US\n    writes: true');
    expect(() => parseConfigFile(withWrites, env)).toThrow(/MB_WRITES_EXPERIMENTAL=true/);
    const f = parseConfigFile(withWrites, { ...env, MB_WRITES_EXPERIMENTAL: 'true' });
    expect(f.connections.map((c) => [c.name, c.writes === true])).toEqual([
      ['ops', false],
      ['shop-a', true],
    ]);
    const c = loadConfig(
      { ...env, MB_WRITES_EXPERIMENTAL: 'true', MB_WRITE_LIMIT: '3', MB_CONFIG: '/x.yaml' },
      () => withWrites,
    );
    expect(c.kind === 'ready' && c.groups).toContain('writes');
    expect(c.kind === 'ready' && c.writes).toEqual({ dailyLimit: 3, priceChangePct: 20, carrierDomains: [] });
    expect(() =>
      loadConfig(
        { ...env, MB_WRITES: 'true', MB_WRITES_EXPERIMENTAL: 'true', MB_CONFIG: '/x.yaml' },
        () => yaml,
      ),
    ).toThrow(/would be ignored/);
  });

  it('loads through MB_CONFIG and lets MB_CONNECTION pick the default', () => {
    const c = loadConfig({ ...env, MB_CONFIG: '/x.yaml', MB_CONNECTION: 'shop-a' }, () => yaml);
    expect(c.kind === 'ready' && c.defaultConnection).toBe('shop-a');
    expect(() => loadConfig({ ...env, ...SELLER, MB_CONFIG: '/x.yaml' }, () => yaml)).toThrow(
      /would be ignored/,
    );
  });
});
