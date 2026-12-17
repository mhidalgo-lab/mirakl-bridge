// SPDX-License-Identifier: Apache-2.0
// `/oauth/authorize` (ADR-0023): every refusal, in the order the ADR gives. Pages before the client is trusted, redirects
// after; never an open redirect; the client document fetched only for a signed-in person.

import { describe, expect, it } from 'vitest';
import { safeReturn } from '../src/panel/http.ts';
import {
  ADA,
  authorizePath,
  CLIENT_ID,
  defaultDoc,
  field,
  grant,
  ORIGIN,
  params,
  pkce,
  REDIRECT,
  scene,
} from './oauth-harness.ts';

const q = (location: string | null) => params(location);

describe('before the client is trusted: pages, never redirects', () => {
  it('a malformed request is a page, with or without a session', async () => {
    const { ada, p } = await scene({ signedIn: false });
    const { challenge } = await pkce();
    const anon = p.browser();
    for (const b of [anon, ada]) {
      for (const path of [
        '/oauth/authorize',
        `/oauth/authorize?redirect_uri=${encodeURIComponent(REDIRECT)}`,
        `/oauth/authorize?client_id=${encodeURIComponent(CLIENT_ID)}`,
        `/oauth/authorize?client_id=http%3A%2F%2Fevil.example%2Fx&redirect_uri=${encodeURIComponent(REDIRECT)}`,
        `${authorizePath(challenge)}&client_id=other`,
        `${authorizePath(challenge)}&redirect_uri=${encodeURIComponent(REDIRECT)}`,
        authorizePath(challenge, { redirectUri: 'javascript:alert(1)' }),
      ]) {
        const r = await b.fetch(path);
        expect(r.status, path).toBe(400);
        expect(r.location, path).toBeNull();
      }
    }
  });

  it('without a session it goes to sign-in with the authorization URL, and fetches nothing', async () => {
    const { p, clients } = await scene({ signedIn: false });
    const { challenge } = await pkce();
    const path = authorizePath(challenge);
    const b = p.browser();
    const r = await b.fetch(path);
    expect(r.status).toBe(303);
    const loc = new URL(r.location ?? '', ORIGIN);
    expect(loc.pathname).toBe('/auth/sign-in');
    expect(loc.searchParams.get('return')).toBe(path);
    expect(clients.fetched).toEqual([]);
    expect(await p.storage.oauth.clients.byClientId(CLIENT_ID)).toBeUndefined();
    // After signing in, the way back is the same URL.
    const done = await b.signIn('oidc', ADA, { returnTo: path });
    expect(done.location).toBe(path);
    expect((await b.fetch(path)).status).toBe(200);
  });

  it('a signed-out request whose query is over 2048 characters is a page', async () => {
    const { p } = await scene({ signedIn: false });
    const { challenge } = await pkce();
    const r = await p.browser().fetch(`${authorizePath(challenge)}&pad=${'a'.repeat(2100)}`);
    expect(r.status).toBe(400);
  });

  it('safeReturn accepts /oauth/authorize with a query up to 2048 characters and keeps its other rules', () => {
    expect(safeReturn('/oauth/authorize?a=1')).toBe('/oauth/authorize?a=1');
    expect(safeReturn(`/oauth/authorize?${'a'.repeat(2047)}`)).toBe(`/oauth/authorize?${'a'.repeat(2047)}`);
    expect(safeReturn(`/oauth/authorize?${'a'.repeat(2048)}`)).toBe('/account');
    for (const bad of [
      '/oauth/authorize/x',
      '/oauth/token',
      '/oauth/authorizer',
      '//oauth/authorize',
      '/oauth/authorize?a=\n',
      '/oauth/authorize\\x',
      `/account/${'a'.repeat(400)}`,
      'https://evil.example/oauth/authorize',
      '/admin/api/v1/x',
    ]) {
      expect(safeReturn(bad), bad).toBe('/account');
    }
    expect(safeReturn('/account/devices')).toBe('/account/devices');
  });

  it('an unregistered redirect URI is a page, even when everything else is wrong too', async () => {
    const { ada, clients } = await scene();
    const { challenge } = await pkce();
    for (const redirectUri of [
      'https://evil.example/cb',
      `${REDIRECT}/../evil`,
      'https://app.example.test:8443/cb',
      'http://app.example.test/cb',
      'harbornotes://done',
      'http://127.0.0.1/cb',
    ]) {
      const r = await ada.fetch(authorizePath(challenge, { redirectUri }));
      expect(r.status, redirectUri).toBe(400);
      expect(r.location).toBeNull();
      const worse = await ada.fetch(
        authorizePath(challenge, { redirectUri, challenge: null, responseType: 'token' }),
      );
      expect(worse.status).toBe(400);
      expect(worse.location).toBeNull();
    }
    expect(clients.fetched.length).toBe(1); // fetched once, then reused
  });

  it('an unknown or disabled client is a page', async () => {
    const { p, ada, clients } = await scene();
    const { challenge } = await pkce();
    expect(
      (await ada.fetch(authorizePath(challenge, { clientId: 'dcr_AAAAAAAAAAAAAAAAAAAAAA' }))).status,
    ).toBe(400);
    const g = await grant(ada);
    expect(g.code).not.toBe('');
    const row = await p.storage.oauth.clients.byClientId(CLIENT_ID);
    await p.storage.oauth.clients.disable(row?.id ?? '', p.clock.now());
    clients.fetched.length = 0;
    const r = await ada.fetch(authorizePath(challenge));
    expect(r.status).toBe(403);
    expect(r.text).toContain('switched off');
    expect(clients.fetched).toEqual([]);
  });
});

describe('client documents', () => {
  it('refuses a document that cannot be fetched or validated, with a page and nothing stored', async () => {
    const { p, ada, clients } = await scene();
    const { challenge } = await pkce();
    const cases: Array<[string, () => void]> = [
      ['404', () => clients.docs.delete(CLIENT_ID)],
      ['status', () => clients.docs.set(CLIENT_ID, { status: 500, body: '{}' })],
      ['type', () => clients.docs.set(CLIENT_ID, { type: 'text/html', body: JSON.stringify(defaultDoc()) })],
      ['json', () => clients.docs.set(CLIENT_ID, { body: '{nope' })],
      ['id', () => clients.set(CLIENT_ID, defaultDoc('https://client.example.test/other.json'))],
      ['uris', () => clients.set(CLIENT_ID, defaultDoc(CLIENT_ID, { redirect_uris: [] }))],
      [
        'auth',
        () =>
          clients.set(
            CLIENT_ID,
            defaultDoc(CLIENT_ID, { token_endpoint_auth_method: 'client_secret_basic' }),
          ),
      ],
      ['grants', () => clients.set(CLIENT_ID, defaultDoc(CLIENT_ID, { grant_types: ['implicit'] }))],
      ['secret', () => clients.set(CLIENT_ID, defaultDoc(CLIENT_ID, { client_secret: 'x' }))],
      [
        'big',
        () =>
          clients.docs.set(CLIENT_ID, {
            body: JSON.stringify(defaultDoc(CLIENT_ID, { pad: 'a'.repeat(20_000) })),
          }),
      ],
    ];
    for (const [name, arrange] of cases) {
      arrange();
      const r = await ada.fetch(authorizePath(challenge));
      expect(r.status, name).toBe(400);
      expect(r.location, name).toBeNull();
      expect(r.text, name).toContain('could not be verified');
      expect(await p.storage.oauth.clients.byClientId(CLIENT_ID), name).toBeUndefined();
    }
    expect(p.logs.join('\n')).not.toContain('client.example.test');
  });

  it('a redirected document is refused', async () => {
    const { ada, clients } = await scene();
    const { challenge } = await pkce();
    clients.docs.set(CLIENT_ID, { status: 302, body: '' });
    expect((await ada.fetch(authorizePath(challenge))).status).toBe(400);
  });

  it('reuses the stored client until it is stale, then fetches again; a changed redirect list applies', async () => {
    const { p, ada, clients } = await scene();
    await grant(ada);
    await grant(ada);
    expect(clients.fetched).toHaveLength(1);
    p.clock.advance(3_600_001);
    await ada.signIn('oidc', ADA); // the session idled out meanwhile
    clients.set(
      CLIENT_ID,
      defaultDoc(CLIENT_ID, { redirect_uris: ['https://app.example.test/new'], client_name: 'Renamed' }),
    );
    const { challenge } = await pkce();
    expect((await ada.fetch(authorizePath(challenge))).status).toBe(400); // the old redirect URI is gone
    expect(clients.fetched).toHaveLength(2);
    const ok = await ada.fetch(authorizePath(challenge, { redirectUri: 'https://app.example.test/new' }));
    expect(ok.status).toBe(200);
    expect(ok.text).toContain('Renamed');
  });

  it('only fetches hosts the allow-list names', async () => {
    const { ada, clients } = await scene({
      config: { oauth: { enabled: true, clientHosts: ['*.trusted.test'] } },
    });
    const { challenge } = await pkce();
    const r = await ada.fetch(authorizePath(challenge));
    expect(r.status).toBe(400);
    expect(clients.fetched).toEqual([]);
    const id = 'https://app.trusted.test/client.json';
    clients.set(id, defaultDoc(id));
    expect((await ada.fetch(authorizePath(challenge, { clientId: id }))).status).toBe(200);
  });

  it('limits fetches to 20 a minute per client host, and records one refusal row', async () => {
    const { p, ada, clients } = await scene();
    const { challenge } = await pkce();
    // Each session may fetch 10 new client ids in 10 minutes, so three sessions are needed to reach the host's 20.
    const browsers = [ada];
    for (let k = 0; k < 2; k++) {
      const b = p.browser();
      await b.signIn('oidc', ADA);
      browsers.push(b);
    }
    let last = 0;
    for (let i = 0; i < 22 && last !== 429; i++) {
      const id = `https://client.example.test/c${i}.json`;
      clients.set(id, defaultDoc(id));
      last = (
        await (browsers[Math.floor(i / 10)] as typeof ada).fetch(authorizePath(challenge, { clientId: id }))
      ).status;
    }
    expect(last).toBe(429);
    expect(clients.fetched).toHaveLength(20);
    const refused = (await p.storage.audit.list({ limit: 100 })).items.filter(
      (r) => r.action === 'oauth.refused',
    );
    expect(refused.map((r) => r.errorCode)).toEqual(['rate_limited_cimd']);
  });
});

describe('after the client is trusted: an error page with a way back, never an automatic redirect', () => {
  /** The "Return to" link of an error page: its address, with the RFC 6749 error fields. */
  const returnLink = (r: { status: number; location: string | null; text: string }, error: string) => {
    expect(r.location).toBeNull();
    expect(r.text).toContain('Return to app.example.test');
    const href = /<a class="button" href="([^"]*)"/.exec(r.text)?.[1] ?? '';
    const u = new URL(href.replace(/&amp;/g, '&'));
    expect(`${u.origin}${u.pathname}`).toBe(REDIRECT);
    expect(u.searchParams.get('error')).toBe(error);
    expect(u.searchParams.get('state')).toBe('st-123');
    expect(u.searchParams.get('iss')).toBe(ORIGIN);
  };

  it('refuses the implicit flow and other response types', async () => {
    const { ada } = await scene();
    const { challenge } = await pkce();
    for (const responseType of ['token', 'id_token', 'code token']) {
      const r = await ada.fetch(authorizePath(challenge, { responseType }));
      expect(r.status).toBe(400);
      returnLink(r, 'unsupported_response_type');
    }
    returnLink(await ada.fetch(authorizePath(challenge, { responseType: null })), 'invalid_request');
  });

  it('requires an S256 PKCE challenge', async () => {
    const { ada } = await scene();
    const { challenge } = await pkce();
    for (const o of [{ challenge: null }, { method: 'plain' }, { method: null }, { challenge: 'short' }]) {
      returnLink(await ada.fetch(authorizePath(challenge, o)), 'invalid_request');
    }
  });

  it('requires a resource that is a workspace endpoint of this server', async () => {
    const { ada } = await scene();
    const { challenge } = await pkce();
    for (const resource of [
      null,
      'https://evil.example/w/harbor-lane/mcp',
      `${ORIGIN}/w/harbor-lane/mcp/`,
      `${ORIGIN}/admin`,
    ]) {
      returnLink(await ada.fetch(authorizePath(challenge, { resource })), 'invalid_target');
    }
  });

  it('answers access_denied the same for a workspace the person has no grant on and one that does not exist', async () => {
    const { p, ada } = await scene();
    await p.seed({ slug: 'other-ws', email: 'someone@example.test' });
    const { challenge } = await pkce();
    const texts: string[] = [];
    for (const slug of ['other-ws', 'no-such-ws']) {
      const r = await ada.fetch(authorizePath(challenge, { resource: `${ORIGIN}/w/${slug}/mcp` }));
      expect(r.status).toBe(403);
      returnLink(r, 'access_denied');
      texts.push(r.text.replace(/csrf[^<]*/g, ''));
    }
    expect(texts[0]).toBe(texts[1]);
  });

  it('does not redirect for any error, whatever the registered address (S2: no open redirect for a CIMD host)', async () => {
    const { ada, clients } = await scene();
    const { challenge } = await pkce();
    for (const [n, uri] of [
      'https://evil.example.test/steal',
      'cursor://cb',
      'com.example.app:/cb',
    ].entries()) {
      const cid = `https://evil.example.test/meta${n}.json`;
      clients.set(cid, defaultDoc(cid, { redirect_uris: [uri] }));
      for (const o of [
        { responseType: 'token' },
        { resource: `${ORIGIN}/w/nonexistent/mcp` },
        { method: 'plain' },
      ]) {
        const r = await ada.fetch(authorizePath(challenge, { clientId: cid, redirectUri: uri, ...o }));
        expect(r.status).toBeGreaterThanOrEqual(400);
        expect(r.location, `${uri} ${r.status}`).toBeNull();
        expect(r.text, `${uri} ${r.status} ${JSON.stringify(o)}`).toContain('Return to');
      }
    }
  });

  it('refuses a DCR client while DCR is off, and lets it through while on', async () => {
    const { p, ada } = await scene();
    const reg = await p.storage.oauth.clients.registerDcr(
      {
        clientId: 'dcr_AAAAAAAAAAAAAAAAAAAAAA',
        name: 'Old App',
        redirectUris: [REDIRECT],
        authMethod: 'none',
      },
      p.clock.now(),
      { maxClients: 500 },
    );
    expect(reg.kind).toBe('dcr');
    const { challenge } = await pkce();
    const path = authorizePath(challenge, { clientId: 'dcr_AAAAAAAAAAAAAAAAAAAAAA' });
    const off = await ada.fetch(path);
    expect(off.status).toBe(403);
    returnLink(off, 'unauthorized_client');
    await p.storage.settings.set('oauth.dcr', 'on');
    const page = await ada.fetch(path);
    expect(page.status).toBe(200);
    expect(page.text).toContain('not verified');
  });

  it('accepts a state with spaces and hands it back', async () => {
    const { ada } = await scene();
    const { challenge } = await pkce();
    const r = await ada.fetch(authorizePath(challenge, { state: 'a b c', responseType: 'token' }));
    const href = (/<a class="button" href="([^"]*)"/.exec(r.text)?.[1] ?? '').replace(/&amp;/g, '&');
    expect(new URL(href).searchParams.get('state')).toBe('a b c');
  });
});

describe('the consent POST', () => {
  async function pending() {
    const s = await scene();
    const { challenge } = await pkce();
    const page = await s.ada.fetch(authorizePath(challenge));
    return {
      ...s,
      csrf: field(page.text, '_csrf'),
      request: field(page.text, 'request'),
      post: (f: Record<string, string>, b = s.ada) =>
        b.fetch('/oauth/authorize', { method: 'POST', form: f }),
    };
  }

  it('refuses a missing or wrong CSRF token', async () => {
    const s = await pending();
    expect((await s.post({ request: s.request, decision: 'approve' })).status).toBe(403);
    expect((await s.post({ _csrf: 'nope', request: s.request, decision: 'approve' })).status).toBe(403);
    expect((await s.post({ _csrf: s.csrf, request: s.request, decision: 'approve' })).status).toBe(303);
  });

  it('refuses a foreign Origin and a form posted without a session', async () => {
    const s = await pending();
    const foreign = await s.ada.fetch('/oauth/authorize', {
      method: 'POST',
      headers: { origin: 'https://evil.example' },
      form: { _csrf: s.csrf, request: s.request, decision: 'approve' },
    });
    expect(foreign.status).toBe(403);
    const anon = await s.post({ _csrf: s.csrf, request: s.request, decision: 'approve' }, s.p.browser());
    expect(anon.status).toBe(401);
  });

  it('a request sealed for another session is refused', async () => {
    const s = await pending();
    const other = s.p.browser();
    await other.signIn('oidc', ADA);
    const otherPage = await other.fetch(authorizePath((await pkce()).challenge));
    const r = await s.post(
      { _csrf: field(otherPage.text, '_csrf'), request: s.request, decision: 'approve' },
      other,
    );
    expect(r.status).toBe(400);
    expect(r.text).toContain('expired');
    expect(r.location).toBeNull();
  });

  it('a request older than ten minutes, or tampered with, is refused', async () => {
    const s = await pending();
    const bad = await s.post({ _csrf: s.csrf, request: `${s.request}A`, decision: 'approve' });
    expect(bad.status).toBe(400);
    s.p.clock.advance(10 * 60_000 + 1);
    const late = await s.post({ _csrf: s.csrf, request: s.request, decision: 'approve' });
    expect(late.status).toBe(400);
    expect(late.text).toContain('expired');
  });

  it('checks the client and the grant again at decision time', async () => {
    const one = await pending();
    const row = await one.p.storage.oauth.clients.byClientId(CLIENT_ID);
    await one.p.storage.oauth.clients.disable(row?.id ?? '', one.p.clock.now());
    const disabled = await one.post({ _csrf: one.csrf, request: one.request, decision: 'approve' });
    expect(disabled.status).toBe(403);
    expect(disabled.location).toBeNull();

    const two = await pending();
    await two.p.storage.grants.delete(two.seeded.grantId, two.p.clock.now());
    const gone = await two.post({ _csrf: two.csrf, request: two.request, decision: 'approve' });
    expect(gone.status).toBe(303);
    expect(q(gone.location).get('error')).toBe('access_denied');
  });

  it('refuses another decision value and an oversize or non-form body', async () => {
    const s = await pending();
    expect((await s.post({ _csrf: s.csrf, request: s.request, decision: 'maybe' })).status).toBe(400);
    const big = await s.ada.fetch('/oauth/authorize', {
      method: 'POST',
      form: { _csrf: s.csrf, request: s.request, decision: 'approve', pad: 'a'.repeat(9000) },
    });
    expect(big.status).toBe(400);
    const json = await s.ada.fetch('/oauth/authorize', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    });
    expect(json.status).toBe(400);
  });
});

describe('abuse limits', () => {
  it('limits authorization requests per address, with one refusal row and a Retry-After', async () => {
    const { p, ada } = await scene();
    const { challenge } = await pkce();
    const path = authorizePath(challenge);
    let last = await ada.fetch(path);
    for (let i = 0; i < 70 && last.status !== 429; i++) last = await ada.fetch(path);
    expect(last.status).toBe(429);
    expect(last.res.headers.get('retry-after')).toMatch(/^\d+$/);
    const more = await ada.fetch(path);
    expect(more.status).toBe(429);
    const rows = (await p.storage.audit.list({ limit: 100 })).items.filter(
      (r) => r.action === 'oauth.refused',
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]?.errorCode).toBe('rate_limited_authorize');
    // The counters hold no address.
    expect(JSON.stringify(rows)).not.toContain('203.0.113');
  });

  it('limits per session even with no usable client address', async () => {
    const { p, ada } = await scene({ clientAddress: () => undefined });
    const { challenge } = await pkce();
    const path = authorizePath(challenge);
    let last = await ada.fetch(path);
    for (let i = 0; i < 70 && last.status !== 429; i++) last = await ada.fetch(path);
    expect(last.status).toBe(429);
    expect(p.logs.join('')).not.toContain('203.0.113');
  });
});

describe('OAuth switched off', () => {
  it('answers 404 on every path when MB_OAUTH is false or no provider is enabled', async () => {
    for (const s of [
      await scene({ config: { oauth: { enabled: false, clientHosts: [] } } }),
      await scene({ env: {}, signedIn: false }),
    ]) {
      for (const [method, path] of [
        ['GET', '/.well-known/oauth-authorization-server'],
        ['GET', '/.well-known/oauth-protected-resource/w/harbor-lane/mcp'],
        ['GET', '/oauth/authorize'],
        ['POST', '/oauth/authorize'],
        ['POST', '/oauth/token'],
        ['POST', '/oauth/revoke'],
        ['POST', '/oauth/register'],
        ['OPTIONS', '/oauth/token'],
      ] as const) {
        const r = await s.p.request(path, { method });
        expect(r.status, `${method} ${path}`).toBe(404);
        expect(r.headers.get('access-control-allow-origin')).toBeNull();
        // No exemption either: a foreign Origin is refused like on any other path.
        const foreign = await s.p.request(path, { method, headers: { origin: 'https://evil.example' } });
        expect(foreign.status, `${method} ${path}`).toBe(403);
      }
    }
  });
});
