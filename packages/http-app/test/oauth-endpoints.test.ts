// SPDX-License-Identifier: Apache-2.0
// Discovery documents, CORS and the Origin exemption, and Dynamic Client Registration (ADR-0023).
import { describe, expect, it } from 'vitest';
import { ORIGIN, scene } from './oauth-harness.ts';

const json = async (r: Response) => (await r.json()) as Record<string, unknown>;
const register = (
  p: { request: (path: string, init?: RequestInit) => Promise<Response> },
  body: unknown,
  headers: Record<string, string> = {},
) =>
  p.request('/oauth/register', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });

describe('discovery', () => {
  it('serves the authorization server metadata with exactly the documented contents', async () => {
    const { p } = await scene();
    const r = await p.request('/.well-known/oauth-authorization-server');
    expect(r.status).toBe(200);
    expect(r.headers.get('cache-control')).toBe('no-store');
    expect(r.headers.get('content-type')).toContain('application/json');
    expect(await json(r)).toEqual({
      issuer: ORIGIN,
      authorization_endpoint: `${ORIGIN}/oauth/authorize`,
      token_endpoint: `${ORIGIN}/oauth/token`,
      revocation_endpoint: `${ORIGIN}/oauth/revoke`,
      response_types_supported: ['code'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none'],
      revocation_endpoint_auth_methods_supported: ['none'],
      scopes_supported: ['mirakl:read', 'mirakl:write'],
      client_id_metadata_document_supported: true,
      authorization_response_iss_parameter_supported: true,
    });
  });

  it('names the registration endpoint and secret methods only while DCR is on', async () => {
    const { p } = await scene();
    await p.storage.settings.set('oauth.dcr', 'on');
    const doc = await json(await p.request('/.well-known/oauth-authorization-server'));
    expect(doc['registration_endpoint']).toBe(`${ORIGIN}/oauth/register`);
    expect(doc['token_endpoint_auth_methods_supported']).toEqual([
      'none',
      'client_secret_basic',
      'client_secret_post',
    ]);
    await p.storage.settings.set('oauth.dcr', 'off');
    expect(
      (await json(await p.request('/.well-known/oauth-authorization-server')))['registration_endpoint'],
    ).toBeUndefined();
  });

  it('serves protected resource metadata for any well-formed slug, whether or not the workspace exists', async () => {
    const { p } = await scene();
    for (const slug of ['harbor-lane', 'no-such-workspace', 'a']) {
      const r = await p.request(`/.well-known/oauth-protected-resource/w/${slug}/mcp`);
      expect(r.status).toBe(200);
      expect(await json(r)).toEqual({
        resource: `${ORIGIN}/w/${slug}/mcp`,
        authorization_servers: [ORIGIN],
        scopes_supported: ['mirakl:read', 'mirakl:write'],
        bearer_methods_supported: ['header'],
      });
    }
    for (const bad of ['Bad_Slug', '-x', 'x-', 'a'.repeat(41), 'a%2Fb', 'a.b']) {
      expect((await p.request(`/.well-known/oauth-protected-resource/w/${bad}/mcp`)).status, bad).toBe(404);
    }
    expect((await p.request('/.well-known/oauth-protected-resource')).status).toBe(404);
    expect((await p.request('/.well-known/openid-configuration')).status).toBe(404);
  });
});

describe('CORS and the Origin check', () => {
  const FOREIGN = 'https://web-client.example';

  it('answers preflight and open CORS on the metadata, token, revoke and register paths', async () => {
    const { p } = await scene();
    await p.storage.settings.set('oauth.dcr', 'on');
    for (const [path, method] of [
      ['/.well-known/oauth-authorization-server', 'GET'],
      ['/.well-known/oauth-protected-resource/w/harbor-lane/mcp', 'GET'],
      ['/oauth/token', 'POST'],
      ['/oauth/revoke', 'POST'],
      ['/oauth/register', 'POST'],
    ] as const) {
      const pre = await p.request(path, {
        method: 'OPTIONS',
        headers: {
          origin: FOREIGN,
          'access-control-request-method': method,
          'access-control-request-headers': 'content-type, authorization',
        },
      });
      expect(pre.status, path).toBe(204);
      expect(pre.headers.get('access-control-allow-origin')).toBe('*');
      expect(pre.headers.get('access-control-allow-methods')).toContain(method);
      expect(pre.headers.get('access-control-allow-headers')).toMatch(/content-type/);
      expect(pre.headers.get('access-control-allow-headers')).toMatch(/authorization/);
      expect(pre.headers.get('access-control-allow-credentials')).toBeNull();
      const real = await p.request(path, {
        method,
        headers: { origin: FOREIGN, 'content-type': 'application/x-www-form-urlencoded' },
        ...(method === 'POST' ? { body: '' } : {}),
      });
      expect(real.status, path).not.toBe(403);
      expect(real.headers.get('access-control-allow-origin'), path).toBe('*');
      expect(real.headers.get('access-control-allow-credentials')).toBeNull();
    }
  });

  it('a foreign Origin is still refused everywhere else, authorize and the MCP endpoint included', async () => {
    const { p, ada } = await scene();
    for (const [path, method] of [
      ['/oauth/authorize', 'POST'],
      ['/oauth/authorize', 'GET'],
      ['/w/harbor-lane/mcp', 'POST'],
      ['/account', 'GET'],
      ['/healthz-not', 'GET'],
    ] as const) {
      const r = await p.request(path, { method, headers: { origin: FOREIGN } });
      expect(r.status, path).toBe(403);
      expect(r.headers.get('access-control-allow-origin')).toBeNull();
    }
    const pre = await p.request('/oauth/authorize', { method: 'OPTIONS', headers: { origin: FOREIGN } });
    expect(pre.status).toBe(403);
    void ada;
  });

  it('the Host check stays on the exempt paths', async () => {
    const { p } = await scene();
    const r = await p.request('https://evil.example/oauth/token', {
      method: 'POST',
      headers: { host: 'evil.example' },
    });
    expect(r.status).toBe(421);
  });

  it('answers no preflight for the registration endpoint while DCR is off', async () => {
    const { p } = await scene();
    const pre = await p.request('/oauth/register', { method: 'OPTIONS', headers: { origin: FOREIGN } });
    expect(pre.status).toBe(404);
  });
});

describe('Dynamic Client Registration', () => {
  it('does not exist while off: 404', async () => {
    const { p } = await scene();
    expect((await register(p, { redirect_uris: ['https://app.example.test/cb'] })).status).toBe(404);
  });

  it('registers a confidential client by default and shows the secret once', async () => {
    const { p } = await scene();
    await p.storage.settings.set('oauth.dcr', 'on');
    const r = await register(p, {
      redirect_uris: ['https://app.example.test/cb'],
      client_name: ' Old\u202e  App ',
    });
    expect(r.status).toBe(201);
    expect(r.headers.get('cache-control')).toBe('no-store');
    const body = await json(r);
    expect(body['client_id']).toMatch(/^dcr_[A-Za-z0-9_-]{22}$/);
    expect(body['client_secret']).toMatch(/^mbs_[A-Za-z0-9_-]{43}$/);
    expect(body['client_secret_expires_at']).toBe(0);
    expect(body).toMatchObject({
      redirect_uris: ['https://app.example.test/cb'],
      client_name: 'Old App',
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'client_secret_basic',
    });
    expect(typeof body['client_id_issued_at']).toBe('number');
    const row = await p.storage.oauth.clients.byClientId(String(body['client_id']));
    expect(row?.secretHash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(row)).not.toContain(String(body['client_secret']));
    const audit = (await p.storage.audit.list({ limit: 20 })).items.find(
      (x) => x.action === 'oauth.register',
    );
    expect(audit?.targetId).toBe(row?.id);
    expect(JSON.stringify(audit)).not.toContain(String(body['client_secret']));
  });

  it('registers a public client without a secret', async () => {
    const { p } = await scene();
    await p.storage.settings.set('oauth.dcr', 'on');
    const body = await json(
      await register(p, { redirect_uris: ['http://127.0.0.1/cb'], token_endpoint_auth_method: 'none' }),
    );
    expect(body['client_secret']).toBeUndefined();
    expect(body['token_endpoint_auth_method']).toBe('none');
  });

  it('refuses bad metadata with RFC 7591 errors', async () => {
    const { p } = await scene();
    await p.storage.settings.set('oauth.dcr', 'on');
    for (const [body, error] of [
      [{ redirect_uris: [] }, 'invalid_redirect_uri'],
      [{ redirect_uris: ['javascript:alert(1)'] }, 'invalid_redirect_uri'],
      [{ redirect_uris: ['http://evil.example/cb'] }, 'invalid_redirect_uri'],
      [{ redirect_uris: ['https://a.example/cb'], grant_types: ['password'] }, 'invalid_client_metadata'],
      [
        { redirect_uris: ['https://a.example/cb'], token_endpoint_auth_method: 'private_key_jwt' },
        'invalid_client_metadata',
      ],
      ['{nope', 'invalid_client_metadata'],
      ['[]', 'invalid_client_metadata'],
    ] as const) {
      const r = await register(p, body);
      expect(r.status).toBe(400);
      expect((await json(r))['error']).toBe(error);
    }
    const form = await p.request('/oauth/register', {
      method: 'POST',
      headers: { 'content-type': 'text/plain' },
      body: '{}',
    });
    expect(form.status).toBe(415);
    const big = await register(p, { redirect_uris: ['https://a.example/cb'], pad: 'a'.repeat(17_000) });
    expect(big.status).toBe(413);
  });

  it('limits registrations to 10 an hour per address, with one refusal row', async () => {
    const { p } = await scene();
    await p.storage.settings.set('oauth.dcr', 'on');
    for (let i = 0; i < 10; i++)
      expect(
        (await register(p, { redirect_uris: ['https://a.example/cb'] }, { 'x-test-ip': '198.51.100.50' }))
          .status,
      ).toBe(201);
    const over = await register(
      p,
      { redirect_uris: ['https://a.example/cb'] },
      { 'x-test-ip': '198.51.100.50' },
    );
    expect(over.status).toBe(429);
    expect(over.headers.get('retry-after')).toMatch(/^\d+$/);
    expect(
      await register(p, { redirect_uris: ['https://a.example/cb'] }, { 'x-test-ip': '198.51.100.51' }),
    ).toHaveProperty('status', 201);
    await register(p, { redirect_uris: ['https://a.example/cb'] }, { 'x-test-ip': '198.51.100.50' });
    const rows = (await p.storage.audit.list({ limit: 100 })).items.filter(
      (r) => r.action === 'oauth.refused',
    );
    expect(rows.map((r) => r.errorCode)).toEqual(['rate_limited_register']);
    p.clock.advance(3_600_001);
    expect(
      (await register(p, { redirect_uris: ['https://a.example/cb'] }, { 'x-test-ip': '198.51.100.50' }))
        .status,
    ).toBe(201);
  });

  it('is full at 500 clients: 503 and nothing written', async () => {
    const { p } = await scene();
    await p.storage.settings.set('oauth.dcr', 'on');
    for (let i = 0; i < 500; i++)
      await p.storage.oauth.clients.registerDcr(
        {
          clientId: `dcr_${String(i).padStart(22, 'A')}`,
          redirectUris: ['https://a.example/cb'],
          authMethod: 'none',
        },
        p.clock.now(),
        { maxClients: 500 },
      );
    const r = await register(p, { redirect_uris: ['https://a.example/cb'] });
    expect(r.status).toBe(503);
    expect((await json(r))['error']).toBe('temporarily_unavailable');
    expect(r.headers.get('retry-after')).toBeTruthy();
  });
});
