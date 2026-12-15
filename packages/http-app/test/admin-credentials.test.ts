// SPDX-License-Identifier: Apache-2.0
// Instances (URL policy, P2-15) and credentials (sealing, probe on save, P2-13).
import { credentialAad, unseal } from '@mirakl-bridge/auth';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  FAKE_CLIENT_ID,
  FAKE_CLIENT_SECRET,
  FAKE_OPERATOR_KEY,
  FAKE_SELLER_KEY,
  FakeMirakl,
} from '../../core/test/harness/index.ts';
import { type Harness, INSTANCE, setup } from './admin-harness.ts';

let h: Harness;
beforeEach(async () => {
  h = await setup();
});

const post = (path: string, body: unknown) => h.call(h.ownerToken, 'POST', path, body);

async function instance(): Promise<string> {
  const r = await post('/instances', INSTANCE);
  expect(r.status).toBe(201);
  return r.json.id;
}

describe('instances', () => {
  it('creates, normalises, lists, gets and deletes', async () => {
    const r = await post('/instances', { ...INSTANCE, environment: 'test' });
    expect(r.status).toBe(201);
    expect(r.json).toMatchObject({
      name: 'harbor',
      apiBase: 'https://harbor-lane.mirakl.net/api',
      tokenUrl: 'https://auth-test.mirakl.net/oauth/token',
    });
    expect((await h.call(h.ownerToken, 'GET', '/instances')).json.items).toHaveLength(1);
    expect((await h.call(h.ownerToken, 'GET', `/instances/${r.json.id}`)).json.name).toBe('harbor');
    expect((await h.call(h.ownerToken, 'DELETE', `/instances/${r.json.id}`)).status).toBe(204);
    expect((await h.call(h.ownerToken, 'GET', `/instances/${r.json.id}`)).status).toBe(404);
  });

  it('refuses addresses the policy does not allow', async () => {
    const bad = [
      'http://harbor-lane.mirakl.net/api',
      'https://shop.example.com/api',
      'https://203.0.113.9/api',
      'https://10.0.0.5/api',
      'https://127.0.0.1/api',
      'https://localhost/api',
      'https://harbor-lane.mirakl.net:8443/api',
      'https://user:pw@harbor-lane.mirakl.net/api',
      'https://harbor-lane.mirakl.net/api?x=1',
      'not a url',
    ];
    for (const apiBase of bad) {
      const r = await post('/instances', { name: 'x', apiBase });
      expect(r.status, apiBase).toBe(422);
      expect(r.json.error.code).toBe('MB_INPUT_INVALID');
      expect(r.json.error.message).toMatch(/^apiBase: /);
    }
    expect((await h.call(h.ownerToken, 'GET', '/instances')).json.items).toHaveLength(0);
  });

  it('refuses token URLs that are not Mirakl authentication servers, and environment plus tokenUrl', async () => {
    const evil = await post('/instances', { ...INSTANCE, tokenUrl: 'https://auth.example.com/oauth/token' });
    expect(evil.status).toBe(422);
    expect(evil.json.error.message).toMatch(/^tokenUrl: /);
    const both = await post('/instances', {
      ...INSTANCE,
      environment: 'dev',
      tokenUrl: 'https://auth.mirakl.net/oauth/token',
    });
    expect(both.status).toBe(422);
    const known = await post('/instances', {
      ...INSTANCE,
      tokenUrl: 'https://auth-preprod.mirakl.net/oauth/token',
    });
    expect(known.status).toBe(201);
  });

  it('allows operator-listed domains, loopback only in test mode', async () => {
    h = await setup({ config: { allowedInstanceDomains: ['shop.example.com'], testMode: true } });
    expect(
      (await post('/instances', { name: 'custom', apiBase: 'https://mkt.shop.example.com' })).status,
    ).toBe(201);
    expect((await post('/instances', { name: 'local', apiBase: 'http://127.0.0.1:9999/api' })).status).toBe(
      201,
    );
  });

  it('asks the host whether a custom domain resolves to a private address', async () => {
    const asked: string[] = [];
    h = await setup({
      config: { allowedInstanceDomains: ['shop.example.com'] },
      deps: {
        resolvesToPrivate: async (host) => {
          asked.push(host);
          if (host.startsWith('private')) return true;
          if (host.startsWith('broken')) throw new Error('dns down');
          return false;
        },
      },
    });
    expect(
      (await post('/instances', { name: 'a', apiBase: 'https://private.shop.example.com' })).status,
    ).toBe(422);
    expect((await post('/instances', { name: 'b', apiBase: 'https://broken.shop.example.com' })).status).toBe(
      422,
    );
    expect((await post('/instances', { name: 'c', apiBase: 'https://public.shop.example.com' })).status).toBe(
      201,
    );
    expect(asked).toEqual(['private.shop.example.com', 'broken.shop.example.com', 'public.shop.example.com']);
  });

  it('refuses a duplicate name and deleting an instance in use', async () => {
    const id = await instance();
    expect((await post('/instances', INSTANCE)).status).toBe(409);
    await post('/credentials', {
      instanceId: id,
      name: 'op',
      role: 'operator',
      authKind: 'bearer',
      secret: FAKE_OPERATOR_KEY,
    });
    const r = await h.call(h.ownerToken, 'DELETE', `/instances/${id}`);
    expect(r.status).toBe(409);
    expect(r.json.error.code).toBe('MB_CONFLICT');
  });
});

describe('credentials: probe on save', () => {
  const cred = (instanceId: string, extra: object) => ({
    instanceId,
    name: 'main',
    role: 'operator',
    authKind: 'bearer',
    secret: FAKE_OPERATOR_KEY,
    ...extra,
  });

  it('an operator key: stored sealed, validation ok, only a hint shown', async () => {
    const id = await instance();
    const r = await post('/credentials', cred(id, {}));
    expect(r.status).toBe(201);
    expect(r.json).toMatchObject({
      instanceId: id,
      name: 'main',
      role: 'operator',
      hint: `…${FAKE_OPERATOR_KEY.slice(-4)}`,
      validation: { status: 'ok', detectedRole: 'operator' },
    });
    expect(r.json.sealed).toBeUndefined();
    const stored = await h.storage.credentials.get(r.json.id);
    expect(JSON.stringify(stored?.sealed)).not.toContain(FAKE_OPERATOR_KEY);
    expect(
      (await unseal(h.deps.keyring, stored?.sealed as never, credentialAad(stored as never))).reveal(),
    ).toBe(FAKE_OPERATOR_KEY);
    // the secret was sent to the instance only
    expect(h.fake.current.apiRequests.length).toBeGreaterThanOrEqual(1);
  });

  it('a shop key: validation holds its shop; the record has a shop only when the admin chose one', async () => {
    const id = await instance();
    const r = await post(
      '/credentials',
      cred(id, { name: 'shop', role: 'seller', authKind: 'api-key', secret: FAKE_SELLER_KEY }),
    );
    expect(r.status).toBe(201);
    expect(r.json.validation).toMatchObject({ status: 'ok', detectedRole: 'seller', shopId: 2001 });
    expect(r.json.shopId).toBeUndefined();
    const chosen = await post(
      '/credentials',
      cred(id, { name: 'shop2', role: 'seller', authKind: 'api-key', secret: FAKE_SELLER_KEY, shopId: 2001 }),
    );
    expect(chosen.json.shopId).toBe(2001);
  });

  it('an OAuth client', async () => {
    const id = await instance();
    const r = await post(
      '/credentials',
      cred(id, { name: 'oauth', authKind: 'oauth2', clientId: FAKE_CLIENT_ID, secret: FAKE_CLIENT_SECRET }),
    );
    expect(r.status).toBe(201);
    expect(r.json.clientId).toBe(FAKE_CLIENT_ID);
    expect(r.json.validation.status).toBe('ok');
    const noClient = await post(
      '/credentials',
      cred(id, { name: 'o2', authKind: 'oauth2', secret: FAKE_CLIENT_SECRET }),
    );
    expect(noClient.status).toBe(400);
    expect(noClient.json.error.message).toContain('clientId');
    const seller = await post(
      '/credentials',
      cred(id, { name: 'o3', role: 'seller', authKind: 'oauth2', clientId: 'c', secret: FAKE_CLIENT_SECRET }),
    );
    expect(seller.status).toBe(422);
  });

  it('refuses a role mismatch with a hint and stores nothing', async () => {
    const id = await instance();
    const asOperator = await post(
      '/credentials',
      cred(id, { role: 'operator', authKind: 'api-key', secret: FAKE_SELLER_KEY }),
    );
    expect(asOperator.status).toBe(422);
    expect(asOperator.json.error.hint).toContain('shop key; create it with role "seller"');
    const asSeller = await post(
      '/credentials',
      cred(id, { name: 'other', role: 'seller', authKind: 'bearer' }),
    );
    expect(asSeller.status).toBe(422);
    expect(asSeller.json.error.hint).toContain('operator key');
    expect((await h.storage.credentials.list({})).items).toHaveLength(0);
  });

  it('refuses a key the instance does not accept', async () => {
    const id = await instance();
    const r = await post('/credentials', cred(id, { secret: 'mb-test-wrong-key-0000' }));
    expect(r.status).toBe(422);
    expect(r.json.error.code).toBe('MB_UPSTREAM_AUTH');
    expect(r.text).not.toContain('mb-test-wrong-key');
    expect((await h.storage.credentials.list({})).items).toHaveLength(0);
  });

  it('stores an unknown result when the instance cannot tell', async () => {
    const id = await instance();
    h.fake.current = new FakeMirakl({ status: 404 });
    const r = await post('/credentials', cred(id, {}));
    expect(r.status).toBe(201);
    expect(r.json.validation.status).toBe('unknown');
    expect(r.json.validation.errorCode).toMatch(/^MB_/);
  });

  it('refuses a bad body: unknown instance, spaces in the secret, short secret, duplicate name', async () => {
    const id = await instance();
    expect((await post('/credentials', cred('ins_aaaaaaaaaaaaaaaaaaaaaaaaaa', {}))).status).toBe(422);
    const spaced = await post('/credentials', cred(id, { secret: 'abc def ghi jkl' }));
    expect(spaced.status).toBe(400);
    expect(spaced.text).not.toContain('abc def');
    expect((await post('/credentials', cred(id, { secret: 'short' }))).status).toBe(400);
    expect((await post('/credentials', cred(id, { extra: 1 }))).status).toBe(400);
    expect((await post('/credentials', cred(id, {}))).status).toBe(201);
    expect((await post('/credentials', cred(id, {}))).status).toBe(409);
  });

  it('replaces a secret: re-sealed, re-probed, one call; a bad one changes nothing', async () => {
    const id = await instance();
    const made = await post('/credentials', cred(id, {}));
    const before = await h.storage.credentials.get(made.json.id);
    const bad = await h.call(h.ownerToken, 'PUT', `/credentials/${made.json.id}/secret`, {
      secret: 'mb-test-bad-secret-1',
    });
    expect(bad.status).toBe(422);
    expect(await h.storage.credentials.get(made.json.id)).toEqual(before);
    const mismatch = await h.call(h.ownerToken, 'PUT', `/credentials/${made.json.id}/secret`, {
      secret: FAKE_SELLER_KEY,
    });
    expect(mismatch.status).toBe(422);
    expect(await h.storage.credentials.get(made.json.id)).toEqual(before);
    h.clock.t += 1000;
    const ok = await h.call(h.ownerToken, 'PUT', `/credentials/${made.json.id}/secret`, {
      secret: FAKE_OPERATOR_KEY,
    });
    expect(ok.status).toBe(200);
    expect(ok.json.sealed).toBeUndefined();
    const after = await h.storage.credentials.get(made.json.id);
    expect(after?.sealed.ct).not.toBe(before?.sealed.ct);
    expect(after?.validation?.checkedAt).toBe(h.clock.t);
    expect(
      (await unseal(h.deps.keyring, after?.sealed as never, credentialAad(after as never))).reveal(),
    ).toBe(FAKE_OPERATOR_KEY);
  });

  it('re-validates on request and stores the new result, for admins too', async () => {
    const id = await instance();
    const made = await post('/credentials', cred(id, {}));
    h.fake.current = new FakeMirakl({ status: 404 });
    h.clock.t += 5000;
    const r = await h.call(h.ownerToken, 'POST', `/credentials/${made.json.id}/validate`);
    expect(r.status).toBe(200);
    expect(r.json.validation).toMatchObject({ status: 'unknown', checkedAt: h.clock.t });
    expect((await h.storage.credentials.get(made.json.id))?.validation?.status).toBe('unknown');
    // the secret is untouched
    const stored = await h.storage.credentials.get(made.json.id);
    expect(
      (await unseal(h.deps.keyring, stored?.sealed as never, credentialAad(stored as never))).reveal(),
    ).toBe(FAKE_OPERATOR_KEY);
    const rows = (await h.storage.audit.list({})).items;
    expect(rows[0]).toMatchObject({ action: 'credential.validate', outcome: 'ok', targetId: made.json.id });
    h.fake.current = new FakeMirakl();
    const adminToken = (
      await h.call(h.ownerToken, 'POST', '/users', {
        name: 'Ben',
        email: 'ben@harbor-lane.example',
        role: 'admin',
      })
    ).json;
    const t = (
      await h.call(h.ownerToken, 'POST', '/tokens', { kind: 'admin', userId: adminToken.id, name: 'b' })
    ).json.token;
    expect((await h.call(t, 'POST', `/credentials/${made.json.id}/validate`)).json.validation.status).toBe(
      'ok',
    );
  });

  it('list, get (never the sealed secret), delete, and deleting a credential a workspace uses', async () => {
    const id = await instance();
    const made = (await post('/credentials', cred(id, {}))).json;
    const list = await h.call(h.ownerToken, 'GET', `/credentials?instanceId=${id}`);
    expect(list.json.items).toHaveLength(1);
    expect(list.text).not.toContain('"sealed"');
    expect((await h.call(h.ownerToken, 'GET', `/credentials/${made.id}`)).text).not.toContain('"sealed"');
    const ws = await h.call(h.ownerToken, 'POST', '/workspaces', {
      slug: 'main',
      name: 'Main',
      instanceId: id,
      credentialId: made.id,
      groups: ['core'],
    });
    expect(ws.status).toBe(201);
    expect((await h.call(h.ownerToken, 'DELETE', `/credentials/${made.id}`)).status).toBe(409);
    await h.call(h.ownerToken, 'DELETE', `/workspaces/${ws.json.id}`);
    expect((await h.call(h.ownerToken, 'DELETE', `/credentials/${made.id}`)).status).toBe(204);
  });

  it('never lets a secret reach a response, an audit row, a record view or a log line', async () => {
    const id = await instance();
    const secrets = [FAKE_OPERATOR_KEY, FAKE_SELLER_KEY, FAKE_CLIENT_SECRET, 'mb-test-bad-key-123456'];
    const a = await post('/credentials', cred(id, {}));
    await post(
      '/credentials',
      cred(id, { name: 'shop', role: 'seller', authKind: 'api-key', secret: FAKE_SELLER_KEY }),
    );
    await post(
      '/credentials',
      cred(id, { name: 'oauth', authKind: 'oauth2', clientId: FAKE_CLIENT_ID, secret: FAKE_CLIENT_SECRET }),
    );
    await post('/credentials', cred(id, { name: 'bad', secret: 'mb-test-bad-key-123456' }));
    await post('/credentials', cred(id, { name: 'mismatch', authKind: 'api-key', secret: FAKE_SELLER_KEY }));
    await h.call(h.ownerToken, 'PUT', `/credentials/${a.json.id}/secret`, { secret: FAKE_OPERATOR_KEY });
    await h.call(h.ownerToken, 'POST', `/credentials/${a.json.id}/validate`);
    await h.call(h.ownerToken, 'GET', '/credentials');
    await h.call(h.ownerToken, 'GET', '/audit');
    const haystack = [...h.seen, ...h.logs, await h.dump()].join('\n');
    for (const s of secrets) expect(haystack, s).not.toContain(s);
    expect(h.logs.length).toBeGreaterThan(0);
  });
});
