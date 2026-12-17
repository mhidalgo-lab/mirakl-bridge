// SPDX-License-Identifier: Apache-2.0
// Regression tests of the review and audit findings on the OAuth server (ADR-0023): the per-address bucket without an
// address, code-reuse audit on a lost race, single-use consent forms, Basic with an empty secret for public clients, and
// the per-session limit on new CIMD client ids.
import { hashToken } from '@mirakl-bridge/auth';
import { describe, expect, it } from 'vitest';
import {
  ADA,
  authorizePath,
  CLIENT_ID,
  defaultDoc,
  exchange,
  field,
  grant,
  params,
  pkce,
  REDIRECT,
  refresh,
  scene,
  token,
} from './oauth-harness.ts';

const str = (v: unknown): string => String(v);
const basic = (id: string, secret: string) =>
  `Basic ${btoa(`${encodeURIComponent(id)}:${encodeURIComponent(secret)}`)}`;

describe('no usable client address (S3)', () => {
  it('shares one registration bucket of 10 an hour instead of skipping the limit', async () => {
    const { p } = await scene({ clientAddress: () => undefined });
    await p.storage.settings.set('oauth.dcr', 'on');
    const register = () =>
      p.request('/oauth/register', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ redirect_uris: ['https://x.example/cb'], token_endpoint_auth_method: 'none' }),
      });
    let created = 0;
    let last = 0;
    for (let i = 0; i < 30; i++) {
      last = (await register()).status;
      if (last === 201) created++;
    }
    expect(created).toBe(10);
    expect(last).toBe(429);
  });

  it('shares one per-address bucket of authorization requests', async () => {
    const { p } = await scene({ clientAddress: () => undefined });
    const { challenge } = await pkce();
    let seen = -1;
    for (let i = 0; i < 70; i++) {
      if ((await p.request(authorizePath(challenge))).status === 429) {
        seen = i;
        break;
      }
    }
    expect(seen).toBe(60);
  });

  it('still never blocks on authentication failures (a shared lock-out would lock everyone out)', async () => {
    const { p, ada } = await scene({ clientAddress: () => undefined });
    await grant(ada);
    for (let i = 0; i < 100; i++) {
      const r = await token(p, {
        grant_type: 'refresh_token',
        client_id: CLIENT_ID,
        refresh_token: `mbr_${'q'.repeat(43)}`,
      });
      if (r.status === 429) break; // the per-client counter, not a block
    }
    const wait = await p.storage.limits.backoffUntil('af:none', p.clock.now());
    expect(wait).toBeUndefined();
  });
});

describe('code reuse in the write path (race)', () => {
  it('audits oauth.replay with code_reuse when the redeeming write finds the code used', async () => {
    const { p, ada } = await scene();
    const g = await grant(ada);
    expect((await exchange(p, g)).status).toBe(200);
    // The second request read the code before the first one used it: stale read, then the guarded write loses.
    const storage = p.storage.oauth as { getCode: (hash: string) => Promise<unknown> };
    const real = storage.getCode.bind(storage);
    storage.getCode = async (hash: string) => {
      const row = (await real(hash)) as Record<string, unknown> | undefined;
      return row === undefined ? row : { ...row, usedAt: undefined };
    };
    const second = await exchange(p, g);
    storage.getCode = real;
    expect(second.json['error']).toBe('invalid_grant');
    const rows = (await p.storage.audit.list({ limit: 100 })).items.filter(
      (r) => r.action === 'oauth.replay',
    );
    expect(rows.map((r) => r.errorCode)).toEqual(['code_reuse']);
    expect(rows[0]?.outcome).toBe('refused');
  });
});

describe('the consent form is single-use', () => {
  async function pending() {
    const s = await scene();
    const { challenge, verifier } = await pkce();
    const page = await s.ada.fetch(authorizePath(challenge));
    return {
      ...s,
      verifier,
      form: (decision: string) => ({
        _csrf: field(page.text, '_csrf'),
        request: field(page.text, 'request'),
        decision,
      }),
      post: (f: Record<string, string>) => s.ada.fetch('/oauth/authorize', { method: 'POST', form: f }),
    };
  }

  it('a second Approve of the same form renders request_expired and issues no second code', async () => {
    const s = await pending();
    const first = await s.post(s.form('approve'));
    expect(first.status).toBe(303);
    const code = params(first.location).get('code') ?? '';
    const second = await s.post(s.form('approve'));
    expect(second.status).toBe(400);
    expect(second.location).toBeNull();
    expect(second.text).toContain('This form expired');
    // The first device is still alive: the first code still redeems and refreshes.
    const t = await exchange(s.p, { code, verifier: s.verifier, location: first.location ?? '' });
    expect(t.status).toBe(200);
    expect((await refresh(s.p, str(t.json['refresh_token']))).status).toBe(200);
    const consents = (await s.p.storage.audit.list({ limit: 100 })).items.filter(
      (r) => r.action === 'oauth.consent',
    );
    expect(consents).toHaveLength(1);
  });

  it('Deny uses the same nonce: a second Deny, or an Approve after Deny, is refused', async () => {
    const s = await pending();
    const deny = await s.post(s.form('deny'));
    expect(deny.status).toBe(303);
    expect(params(deny.location).get('error')).toBe('access_denied');
    expect((await s.post(s.form('deny'))).status).toBe(400);
    const late = await s.post(s.form('approve'));
    expect(late.status).toBe(400);
    expect(late.text).toContain('This form expired');
  });

  it('a malformed decision does not spend the form', async () => {
    const s = await pending();
    expect((await s.post(s.form('maybe'))).status).toBe(400);
    expect((await s.post(s.form('approve'))).status).toBe(303);
  });

  it('two separate authorize pages carry different nonces and both work', async () => {
    const s = await scene();
    const { challenge } = await pkce();
    const a = await s.ada.fetch(authorizePath(challenge));
    const b = await s.ada.fetch(authorizePath(challenge));
    expect(field(a.text, 'request')).not.toBe(field(b.text, 'request'));
    const post = (page: { text: string }) =>
      s.ada.fetch('/oauth/authorize', {
        method: 'POST',
        form: { _csrf: field(page.text, '_csrf'), request: field(page.text, 'request'), decision: 'approve' },
      });
    expect((await post(a)).status).toBe(303);
    expect((await post(b)).status).toBe(303);
  });
});

describe('Basic with an empty secret (RFC 6749 section 2.3.1)', () => {
  it('identifies a public client as "none", and only a public client', async () => {
    const { p, ada } = await scene();
    const g = await grant(ada);
    const viaBasic = await token(
      p,
      {
        grant_type: 'authorization_code',
        code: g.code,
        redirect_uri: REDIRECT,
        code_verifier: g.verifier,
      },
      { authorization: basic(CLIENT_ID, '') },
    );
    expect(viaBasic.status).toBe(200);
    const again = await token(
      p,
      { grant_type: 'refresh_token', refresh_token: str(viaBasic.json['refresh_token']) },
      { authorization: basic(CLIENT_ID, '') },
    );
    expect(again.status).toBe(200);

    const secret = `mbs_${'c'.repeat(43)}`;
    await p.storage.oauth.clients.registerDcr(
      {
        clientId: 'dcr_DDDDDDDDDDDDDDDDDDDDDD',
        redirectUris: [REDIRECT],
        authMethod: 'client_secret_basic',
        secretHash: await hashToken(secret),
      },
      p.clock.now(),
      { maxClients: 500 },
    );
    const conf = await token(
      p,
      { grant_type: 'refresh_token', refresh_token: `mbr_${'a'.repeat(43)}` },
      { authorization: basic('dcr_DDDDDDDDDDDDDDDDDDDDDD', '') },
    );
    expect(conf.json['error']).toBe('invalid_client');
    expect(conf.status).toBe(401);
  });
});

describe('new CIMD client ids per session (S5)', () => {
  it('allows 10 new ids per session per 10 minutes, and spares stored ones and other sessions', async () => {
    const { p, ada, clients } = await scene();
    const { challenge } = await pkce();
    const id = (i: number) => `https://host${i}.example.test/m.json`;
    for (let i = 0; i < 12; i++) clients.set(id(i), defaultDoc(id(i)));
    for (let i = 0; i < 10; i++) {
      expect((await ada.fetch(authorizePath(challenge, { clientId: id(i) }))).status).toBe(200);
    }
    const eleventh = await ada.fetch(authorizePath(challenge, { clientId: id(10) }));
    expect(eleventh.status).toBe(429);
    const fetched = clients.fetched.length;
    // A stored (fresh) client id is not "new": it still works, with no fetch.
    expect((await ada.fetch(authorizePath(challenge, { clientId: id(3) }))).status).toBe(200);
    expect(clients.fetched).toHaveLength(fetched);
    // Another session has its own budget.
    const other = p.browser();
    await other.signIn('oidc', ADA);
    expect((await other.fetch(authorizePath(challenge, { clientId: id(10) }))).status).toBe(200);
    const rows = (await p.storage.audit.list({ limit: 100 })).items.filter(
      (r) => r.action === 'oauth.refused',
    );
    expect(rows.map((r) => r.errorCode)).toEqual(['rate_limited_cimd_session']);
    p.clock.advance(10 * 60_000 + 1);
    expect((await ada.fetch(authorizePath(challenge, { clientId: id(11) }))).status).toBe(200);
  });
});
