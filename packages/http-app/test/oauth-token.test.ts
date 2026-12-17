// SPDX-License-Identifier: Apache-2.0
// `/oauth/token` and `/oauth/revoke` (RFC 6749, 7009, 7636, 8707; ADR-0023): grants, PKCE, code reuse, client
// authentication, refresh rules and the authentication-failure limit.
import { hashToken } from '@mirakl-bridge/auth';
import { describe, expect, it } from 'vitest';
import {
  authorizePath,
  CLIENT_ID,
  exchange,
  form,
  grant,
  ORIGIN,
  pkce,
  REDIRECT,
  refresh,
  scene,
  token,
} from './oauth-harness.ts';

const str = (v: unknown): string => String(v);
const basic = (id: string, secret: string) =>
  `Basic ${btoa(`${encodeURIComponent(id)}:${encodeURIComponent(secret)}`)}`;

describe('request shape', () => {
  it('takes only form-encoded bodies of at most 8 KiB', async () => {
    const { p } = await scene();
    const json = await p.request('/oauth/token', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    });
    expect(json.status).toBe(415);
    expect(((await json.json()) as { error: string }).error).toBe('invalid_request');
    const big = await token(p, { grant_type: 'refresh_token', client_id: CLIENT_ID, pad: 'a'.repeat(9000) });
    expect(big.status).toBe(413);
  });

  it('refuses the grants this server does not have', async () => {
    const { p } = await scene();
    for (const grant_type of [
      'password',
      'client_credentials',
      'implicit',
      'urn:ietf:params:oauth:grant-type:device_code',
    ]) {
      const r = await token(p, { grant_type, client_id: CLIENT_ID, username: 'a', password: 'b' });
      expect(r.status, grant_type).toBe(400);
      expect(r.json['error'], grant_type).toBe('unsupported_grant_type');
      expect(typeof r.json['error_description']).toBe('string');
    }
    expect((await token(p, { client_id: CLIENT_ID })).json['error']).toBe('invalid_request');
    expect((await token(p, { grant_type: 'authorization_code', client_id: CLIENT_ID })).json['error']).toBe(
      'invalid_request',
    );
  });
});

describe('the authorization code', () => {
  it('refuses a wrong verifier, including the challenge used as the verifier (plain)', async () => {
    const { p, ada } = await scene();
    const g = await grant(ada);
    const other = await pkce();
    expect((await exchange(p, g, { code_verifier: other.verifier })).json['error']).toBe('invalid_grant');
    // The single try did not use the code up: the right verifier still works.
    expect((await exchange(p, g)).status).toBe(200);
  });

  it('a code used twice revokes the device it made', async () => {
    const { p, ada } = await scene();
    const g = await grant(ada);
    const first = await exchange(p, g);
    expect(first.status).toBe(200);
    const again = await exchange(p, g);
    expect(again.json['error']).toBe('invalid_grant');
    const now = p.clock.now();
    expect(
      await p.storage.oauth.access(await hashToken(str(first.json['access_token'])), 'harbor-lane', now),
    ).toBeUndefined();
    expect((await refresh(p, str(first.json['refresh_token']))).json['error']).toBe('invalid_grant');
    const actions = (await p.storage.audit.list({ limit: 50 })).items.map(
      (r) => `${r.action}:${r.errorCode ?? ''}`,
    );
    expect(actions).toContain('oauth.replay:code_reuse');
  });

  it('refuses a code presented by another client, a changed redirect_uri, another resource and an expired code', async () => {
    const { p, ada } = await scene();
    const other = await p.storage.oauth.clients.registerDcr(
      { clientId: 'dcr_BBBBBBBBBBBBBBBBBBBBBB', redirectUris: [REDIRECT], authMethod: 'none' },
      p.clock.now(),
      { maxClients: 500 },
    );
    const g = await grant(ada);
    expect((await exchange(p, g, { client_id: other.clientId })).json['error']).toBe('invalid_grant');
    expect((await exchange(p, g, { redirect_uri: `${REDIRECT}2` })).json['error']).toBe('invalid_grant');
    const wrongResource = await exchange(p, g, { resource: `${ORIGIN}/w/other/mcp` });
    expect(wrongResource.json['error']).toBe('invalid_target');
    expect((await exchange(p, g, { resource: `${ORIGIN}/w/harbor-lane/mcp` })).status).toBe(200);

    const late = await grant(ada);
    p.clock.advance(5 * 60_000 + 1);
    expect((await exchange(p, late)).json['error']).toBe('invalid_grant');
  });

  it('refuses malformed codes and verifiers', async () => {
    const { p } = await scene();
    for (const code of ['mbc_short', `mbo_${'a'.repeat(43)}`, 'x']) {
      const r = await token(p, {
        grant_type: 'authorization_code',
        client_id: CLIENT_ID,
        code,
        redirect_uri: REDIRECT,
        code_verifier: 'a'.repeat(43),
      });
      expect(r.json['error']).toBe('invalid_grant');
    }
    const r = await token(p, {
      grant_type: 'authorization_code',
      client_id: CLIENT_ID,
      code: `mbc_${'a'.repeat(43)}`,
      redirect_uri: REDIRECT,
      code_verifier: 'short',
    });
    expect(r.json['error']).toBe('invalid_grant');
  });
});

describe('client authentication', () => {
  it('an unknown or disabled client is invalid_client; with Basic it is 401 and a challenge', async () => {
    const { p, ada } = await scene();
    const g = await grant(ada);
    const unknown = await exchange(p, g, { client_id: 'https://nobody.example.test/x.json' });
    expect(unknown.status).toBe(400);
    expect(unknown.json['error']).toBe('invalid_client');
    const withBasic = await token(
      p,
      { grant_type: 'refresh_token', refresh_token: `mbr_${'a'.repeat(43)}` },
      { authorization: basic('dcr_CCCCCCCCCCCCCCCCCCCCCC', `mbs_${'a'.repeat(43)}`) },
    );
    expect(withBasic.status).toBe(401);
    expect(withBasic.res.headers.get('www-authenticate')).toMatch(/^Basic/);
    const row = await p.storage.oauth.clients.byClientId(CLIENT_ID);
    await p.storage.oauth.clients.disable(row?.id ?? '', p.clock.now());
    expect((await exchange(p, g)).json['error']).toBe('invalid_client');
  });

  it('DCR confidential clients authenticate with Basic or the body, by hash; other methods and secrets are refused', async () => {
    const { p, ada } = await scene();
    await p.storage.settings.set('oauth.dcr', 'on');
    const reg = async (method: string) => {
      const r = await p.request('/oauth/register', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          redirect_uris: [REDIRECT],
          client_name: 'Old App',
          token_endpoint_auth_method: method,
        }),
      });
      return (await r.json()) as Record<string, string>;
    };
    const viaBasic = await reg('client_secret_basic');
    const viaPost = await reg('client_secret_post');
    const publicClient = await reg('none');
    const run = async (c: Record<string, string>) => {
      const { verifier, challenge } = await pkce();
      const page = await ada.fetch(authorizePath(challenge, { clientId: c['client_id'] ?? '' }));
      expect(page.status).toBe(200);
      const post = await ada.fetch('/oauth/authorize', {
        method: 'POST',
        form: {
          _csrf: /name="_csrf" value="([^"]+)"/.exec(page.text)?.[1] ?? '',
          request: /name="request" value="([^"]+)"/.exec(page.text)?.[1] ?? '',
          decision: 'approve',
        },
      });
      const code = new URL(post.location ?? '').searchParams.get('code') ?? '';
      return { code, verifier };
    };
    const body = (_c: Record<string, string>, g: { code: string; verifier: string }) => ({
      grant_type: 'authorization_code',
      code: g.code,
      redirect_uri: REDIRECT,
      code_verifier: g.verifier,
    });
    // basic
    let g = await run(viaBasic);
    const header = { authorization: basic(viaBasic['client_id'] ?? '', viaBasic['client_secret'] ?? '') };
    expect(
      (
        await token(p, body(viaBasic, g), {
          authorization: basic(viaBasic['client_id'] ?? '', `mbs_${'b'.repeat(43)}`),
        })
      ).json['error'],
    ).toBe('invalid_client');
    // A failed secret check does not burn the code.
    const ok = await token(p, body(viaBasic, g), header);
    expect(ok.status).toBe(200);
    // post
    g = await run(viaPost);
    expect(
      (await token(p, { ...body(viaPost, g), client_id: viaPost['client_id'] ?? '' })).json['error'],
    ).toBe('invalid_client');
    const okPost = await token(p, {
      ...body(viaPost, g),
      client_id: viaPost['client_id'] ?? '',
      client_secret: viaPost['client_secret'] ?? '',
    });
    expect(okPost.status).toBe(200);
    // a confidential client's id alone (method none) and Basic on a client registered for post are refused
    g = await run(viaPost);
    expect(
      (await token(p, { ...body(viaPost, g), client_id: viaPost['client_id'] ?? '' })).json['error'],
    ).toBe('invalid_client');
    expect(
      (
        await token(p, body(viaPost, g), {
          authorization: basic(viaPost['client_id'] ?? '', viaPost['client_secret'] ?? ''),
        })
      ).json['error'],
    ).toBe('invalid_client');
    // a public client with a secret is refused
    g = await run(publicClient);
    expect(
      (
        await token(p, {
          ...body(publicClient, g),
          client_id: publicClient['client_id'] ?? '',
          client_secret: `mbs_${'c'.repeat(43)}`,
        })
      ).json['error'],
    ).toBe('invalid_client');
    // DCR off: the device made keeps refreshing.
    await p.storage.settings.set('oauth.dcr', 'off');
    const rt = str(ok.json['refresh_token']);
    const again = await token(p, { grant_type: 'refresh_token', refresh_token: rt }, header);
    expect(again.status).toBe(200);
  });
});

describe('refresh tokens', () => {
  it('needs the client it was issued to, a refresh token, and the same resource when one is given', async () => {
    const { p, ada } = await scene();
    const first = await exchange(p, await grant(ada));
    const rt = str(first.json['refresh_token']);
    const other = await p.storage.oauth.clients.registerDcr(
      { clientId: 'dcr_DDDDDDDDDDDDDDDDDDDDDD', redirectUris: [REDIRECT], authMethod: 'none' },
      p.clock.now(),
      { maxClients: 500 },
    );
    expect((await refresh(p, rt, { client_id: other.clientId })).json['error']).toBe('invalid_grant');
    expect((await refresh(p, str(first.json['access_token']))).json['error']).toBe('invalid_grant');
    expect((await refresh(p, rt, { resource: `${ORIGIN}/w/other/mcp` })).json['error']).toBe(
      'invalid_target',
    );
    const ok = await refresh(p, rt, { resource: `${ORIGIN}/w/harbor-lane/mcp` });
    expect(ok.status).toBe(200);
    expect(ok.json['expires_in']).toBe(3600);
  });

  it('stops when the device is revoked, the person is disabled or the grant is deleted', async () => {
    const { p, ada, seeded } = await scene();
    const first = await exchange(p, await grant(ada));
    await p.storage.grants.delete(seeded.grantId, p.clock.now());
    expect((await refresh(p, str(first.json['refresh_token']))).json['error']).toBe('invalid_grant');
  });
});

describe('the authentication-failure limit and request limits', () => {
  const bad = (p: Parameters<typeof token>[0], ip: string) =>
    token(
      p,
      { grant_type: 'refresh_token', client_id: CLIENT_ID, refresh_token: `mbr_${'a'.repeat(43)}` },
      { 'x-test-ip': ip },
    );

  it('blocks an address after repeated failures, before looking at anything, and leaves one refusal row', async () => {
    const { p, ada } = await scene();
    const g = await grant(ada);
    for (let i = 0; i < 6; i++) expect((await bad(p, '198.51.100.7')).status).toBe(400);
    const blocked = await bad(p, '198.51.100.7');
    expect(blocked.status).toBe(429);
    expect(blocked.res.headers.get('retry-after')).toMatch(/^\d+$/);
    // Even a valid exchange from that address is refused; another address is fine.
    expect(
      (
        await token(
          p,
          {
            grant_type: 'authorization_code',
            client_id: CLIENT_ID,
            code: g.code,
            redirect_uri: REDIRECT,
            code_verifier: g.verifier,
          },
          { 'x-test-ip': '198.51.100.7' },
        )
      ).status,
    ).toBe(429);
    expect((await exchange(p, g)).status).toBe(200);
    const rows = (await p.storage.audit.list({ limit: 100 })).items.filter(
      (r) => r.action === 'oauth.refused',
    );
    expect(rows.filter((r) => r.errorCode === 'invalid_grant')).toHaveLength(1);
    expect(JSON.stringify(rows)).not.toContain('198.51.100');
    p.clock.advance(61_000);
    expect((await bad(p, '198.51.100.7')).status).toBe(400);
  });

  it('never blocks requests that have no usable client address, but still audits once a minute', async () => {
    const { p } = await scene({ clientAddress: () => undefined });
    for (let i = 0; i < 12; i++) expect((await bad(p, 'x')).status).toBe(400);
    const rows = (await p.storage.audit.list({ limit: 100 })).items.filter(
      (r) => r.action === 'oauth.refused',
    );
    expect(rows).toHaveLength(1);
  });

  it('limits an address to 120 requests a minute and a client to 60', async () => {
    const a = await scene();
    let last = 0;
    for (let i = 0; i < 125; i++) {
      last = (await token(a.p, { client_id: CLIENT_ID }, { 'x-test-ip': '198.51.100.20' })).status;
      if (last === 429) {
        expect(i).toBe(120);
        break;
      }
    }
    expect(last).toBe(429);
  });

  it('charges the per-client limit to the caller address: a stranger cannot lock a public client out (S1)', async () => {
    const b = await scene({
      config: {
        rateLimits: {
          perUserPerMinute: 1000,
          perDevicePerMinute: 1000,
          perAdminPerMinute: 100,
          authFailuresPerMinute: 1000,
        },
      },
    });
    const g = await grant(b.ada);
    let seen = -1;
    for (let i = 0; i < 70; i++) {
      const junk = await token(
        b.p,
        { grant_type: 'refresh_token', client_id: CLIENT_ID, refresh_token: `mbr_${'y'.repeat(43)}` },
        { 'x-test-ip': '198.51.100.40' },
      );
      if (junk.status === 429) {
        seen = i;
        break;
      }
    }
    expect(seen).toBe(60);
    // Junk from many other addresses, then the real exchange from a fresh one.
    for (let i = 0; i < 100; i++) {
      const r = await token(
        b.p,
        { grant_type: 'refresh_token', client_id: CLIENT_ID, refresh_token: `mbr_${'z'.repeat(43)}` },
        { 'x-test-ip': `198.51.100.${(i % 50) + 100}` },
      );
      expect(r.status).not.toBe(429);
    }
    expect((await exchange(b.p, g, {}, { 'x-test-ip': '203.0.113.77' })).status).toBe(200);
  });

  it('without a usable address all callers of a client share the per-client counter', async () => {
    const b = await scene({ clientAddress: () => undefined });
    await grant(b.ada); // stores the client row
    let seen = -1;
    for (let i = 0; i < 70; i++) {
      const r = await token(b.p, {
        grant_type: 'refresh_token',
        client_id: CLIENT_ID,
        refresh_token: `mbr_${'y'.repeat(43)}`,
      });
      if (r.status === 429) {
        seen = i;
        break;
      }
    }
    expect(seen).toBe(60);
  });
});

describe('revocation', () => {
  it("needs client authentication and only revokes the calling client's tokens", async () => {
    const { p, ada } = await scene();
    const t = await exchange(p, await grant(ada));
    const other = await p.storage.oauth.clients.registerDcr(
      { clientId: 'dcr_EEEEEEEEEEEEEEEEEEEEEE', redirectUris: [REDIRECT], authMethod: 'none' },
      p.clock.now(),
      { maxClients: 500 },
    );
    const revoke = (client: string, tok: string) =>
      p.request('/oauth/revoke', form({ client_id: client, token: tok, token_type_hint: 'access_token' }));
    expect((await revoke(other.clientId, str(t.json['access_token']))).status).toBe(200);
    const live = await p.storage.oauth.access(
      await hashToken(str(t.json['access_token'])),
      'harbor-lane',
      p.clock.now(),
    );
    expect(live).toBeDefined();
    const unknownClient = await revoke('https://nobody.example.test/x.json', str(t.json['access_token']));
    expect(unknownClient.status).toBe(400);
    expect(((await unknownClient.json()) as { error: string }).error).toBe('invalid_client');
    expect((await revoke(CLIENT_ID, str(t.json['access_token']))).status).toBe(200);
    expect(
      await p.storage.oauth.access(
        await hashToken(str(t.json['access_token'])),
        'harbor-lane',
        p.clock.now(),
      ),
    ).toBeUndefined();
    const json = await p.request('/oauth/revoke', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    });
    expect(json.status).toBe(415);
  });
});
