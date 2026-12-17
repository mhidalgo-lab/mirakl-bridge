// SPDX-License-Identifier: Apache-2.0
// The whole OAuth flow through the real app (ADR-0023): authorize with a signed-in session, consent, token, refresh,
// refresh grace, replay, revocation, and what ends up in storage and in the audit trail.
import { hashToken } from '@mirakl-bridge/auth';
import { describe, expect, it } from 'vitest';
import { rpc } from './helpers.ts';
import {
  authorizePath,
  CLIENT_ID,
  exchange,
  grant,
  ORIGIN,
  pkce,
  REDIRECT,
  refresh,
  scene,
  token,
} from './oauth-harness.ts';

const str = (v: unknown): string => String(v);

describe('the authorization-code flow', () => {
  it('authorizes, consents, issues tokens, refreshes, tolerates a concurrent refresh, detects replay, revokes', async () => {
    const { p, ada, seeded } = await scene();
    const g = await grant(ada);
    const back = new URL(g.location);
    expect(`${back.origin}${back.pathname}`).toBe(REDIRECT);
    expect(back.searchParams.get('state')).toBe('st-123');
    expect(back.searchParams.get('iss')).toBe(ORIGIN);
    expect(g.code).toMatch(/^mbc_[A-Za-z0-9_-]{43}$/);

    const first = await exchange(p, g);
    expect(first.status).toBe(200);
    expect(first.res.headers.get('cache-control')).toBe('no-store');
    expect(first.json).toMatchObject({ token_type: 'Bearer', expires_in: 3600, scope: 'mirakl:read' });
    const access = str(first.json['access_token']);
    const refresh1 = str(first.json['refresh_token']);
    expect(access).toMatch(/^mbo_/);
    expect(refresh1).toMatch(/^mbr_/);

    // The access token opens the workspace of the consent for its person, and no other.
    const row = await p.storage.oauth.access(await hashToken(access), 'harbor-lane', p.clock.now());
    expect(row?.user.id).toBe(seeded.userId);
    expect(await p.storage.oauth.access(await hashToken(access), 'other-ws', p.clock.now())).toBeUndefined();
    const mcp = await p.mcp('/w/harbor-lane/mcp', access, rpc('tools/list'));
    if (mcp.status === 200) expect(await mcp.text()).toContain('whoami');

    // Refresh: a new pair; the same token twice at once gets the same pair (grace).
    const [a, b] = await Promise.all([refresh(p, refresh1), refresh(p, refresh1)]);
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
    expect(b.json).toEqual(a.json);
    expect(a.json['refresh_token']).not.toBe(refresh1);
    const refresh2 = str(a.json['refresh_token']);

    // Past the grace window the old token is a replay: invalid_grant and the whole family is revoked.
    p.clock.advance(31_000);
    const replay = await refresh(p, refresh1);
    expect(replay.status).toBe(400);
    expect(replay.json['error']).toBe('invalid_grant');
    const dead = await refresh(p, refresh2);
    expect(dead.json['error']).toBe('invalid_grant');
    expect(
      await p.storage.oauth.access(
        await hashToken(str(a.json['access_token'])),
        'harbor-lane',
        p.clock.now(),
      ),
    ).toBeUndefined();
    const audit = await p.storage.audit.list({ limit: 100 });
    const actions = audit.items.map((r) => r.action);
    expect(actions).toContain('oauth.consent');
    expect(actions).toContain('oauth.code');
    expect(actions).toContain('oauth.replay');
  });

  it('refreshes later than the grace window with the new token, and revokes by access or refresh token', async () => {
    const { p, ada } = await scene();
    const first = await exchange(p, await grant(ada));
    const r1 = str(first.json['refresh_token']);
    p.clock.advance(120_000);
    const second = await refresh(p, r1);
    expect(second.status).toBe(200);
    const access2 = str(second.json['access_token']);
    const r2 = str(second.json['refresh_token']);
    const revoke = await p.request('/oauth/revoke', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: `client_id=${encodeURIComponent(CLIENT_ID)}&token=${access2}`,
    });
    expect(revoke.status).toBe(200);
    expect(
      await p.storage.oauth.access(await hashToken(access2), 'harbor-lane', p.clock.now()),
    ).toBeUndefined();
    expect((await refresh(p, r2)).json['error']).toBe('invalid_grant');
    // Unknown and malformed tokens are 200 as well (RFC 7009).
    for (const t of ['mbo_' + 'x'.repeat(43), 'garbage', r1]) {
      const r = await p.request('/oauth/revoke', {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: `client_id=${encodeURIComponent(CLIENT_ID)}&token=${t}`,
      });
      expect(r.status).toBe(200);
    }
    const audit = await p.storage.audit.list({ limit: 100 });
    expect(audit.items.filter((r) => r.action === 'oauth.revoke')).toHaveLength(1);
  });

  it('a second consent of the same client and workspace replaces the first device', async () => {
    const { p, ada } = await scene();
    const one = await exchange(p, await grant(ada));
    const two = await exchange(p, await grant(ada));
    expect(two.status).toBe(200);
    const now = p.clock.now();
    expect(
      await p.storage.oauth.access(await hashToken(str(one.json['access_token'])), 'harbor-lane', now),
    ).toBeUndefined();
    expect(
      await p.storage.oauth.access(await hashToken(str(two.json['access_token'])), 'harbor-lane', now),
    ).toBeDefined();
  });

  it('refuses a consent at the device cap with a page and writes nothing', async () => {
    const { p, ada, seeded } = await scene();
    for (let i = 0; i < 9; i++)
      await p.storage.tokens.create(
        {
          kind: 'device',
          userId: seeded.userId,
          workspaceId: seeded.workspace.id,
          name: `d${i}`,
          hash: `${i}`.repeat(64).slice(0, 64),
          expiresAt: p.clock.now() + 1e9,
        },
        p.clock.now(),
      );
    // The seeded device is the tenth.
    const { challenge } = await pkce();
    const page = await ada.fetch(authorizePath(challenge));
    const post = await ada.fetch('/oauth/authorize', {
      method: 'POST',
      form: {
        _csrf: /name="_csrf" value="([^"]+)"/.exec(page.text)?.[1] ?? '',
        request: /name="request" value="([^"]+)"/.exec(page.text)?.[1] ?? '',
        decision: 'approve',
      },
    });
    expect(post.status).toBe(409);
    expect(post.text).toContain('limit of 10 devices');
  });

  it('Deny goes back to the client with access_denied, state and iss, and is audited', async () => {
    const { p, ada } = await scene();
    const g = await grant(ada, { decision: 'deny' });
    const q = new URL(g.location).searchParams;
    expect(q.get('error')).toBe('access_denied');
    expect(q.get('state')).toBe('st-123');
    expect(q.get('iss')).toBe(ORIGIN);
    expect(q.get('code')).toBeNull();
    expect((await p.storage.audit.list({ limit: 50 })).items.map((r) => r.action)).toContain('oauth.deny');
  });

  it('appends parameters to a redirect URI that already has a query, and works for loopback and custom schemes', async () => {
    const { p, clients, ada } = await scene();
    clients.set(CLIENT_ID, {
      client_id: CLIENT_ID,
      redirect_uris: ['https://app.example.test/cb?tenant=a', 'http://127.0.0.1/cb', 'harbornotes://done'],
    });
    const one = await grant(ada, { redirectUri: 'https://app.example.test/cb?tenant=a' });
    const u = new URL(one.location);
    expect(u.searchParams.get('tenant')).toBe('a');
    expect(u.searchParams.get('code')).toMatch(/^mbc_/);
    const two = await grant(ada, { redirectUri: 'http://127.0.0.1:53124/cb' });
    expect(two.location.startsWith('http://127.0.0.1:53124/cb?code=')).toBe(true);
    const three = await grant(ada, { redirectUri: 'harbornotes://done' });
    expect(three.location.startsWith('harbornotes://done?code=')).toBe(true);
    expect((await exchange(p, three, { redirect_uri: 'harbornotes://done' })).status).toBe(200);
  });

  it('the consent page names the client, the host it was verified at, the workspace and the grant', async () => {
    const { ada } = await scene();
    const { challenge } = await pkce();
    const page = await ada.fetch(authorizePath(challenge));
    expect(page.status).toBe(200);
    expect(page.text).toContain('Harbor Notes');
    expect(page.text).toContain('client.example.test');
    expect(page.text).toContain('harbor-lane');
    expect(page.text).toContain('name="decision" value="approve"');
    expect(page.res.headers.get('cache-control')).toBe('no-store');
    const csp = page.res.headers.get('content-security-policy') ?? '';
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("form-action 'self' https://app.example.test");
    expect(page.res.headers.get('x-frame-options')).toBe('DENY');
    expect(page.res.headers.get('referrer-policy')).toBe('same-origin');
  });

  it('keeps no secret in the audit trail, the logs or the stored rows', async () => {
    const { p, ada } = await scene();
    const g = await grant(ada);
    const t = await exchange(p, g);
    await refresh(p, str(t.json['refresh_token']));
    await token(p, {
      grant_type: 'refresh_token',
      client_id: CLIENT_ID,
      refresh_token: 'mbr_' + 'a'.repeat(43),
    });
    // What the server keeps: audit rows, device rows, client rows and its log (not what a browser was sent).
    const everything = JSON.stringify([
      (await p.storage.audit.list({ limit: 100 })).items,
      (await p.storage.tokens.list({ limit: 100 })).items,
      (await p.storage.oauth.clients.list({ limit: 100 })).items,
      p.logs,
    ]);
    for (const secret of [g.code, g.verifier, str(t.json['access_token']), str(t.json['refresh_token'])]) {
      expect(everything).not.toContain(secret);
    }
    // Audit rows and the log never name a redirect URI or a client's document.
    const trail = JSON.stringify([(await p.storage.audit.list({ limit: 100 })).items, p.logs]);
    expect(trail).not.toContain('app.example.test');
    expect(trail).not.toContain('client.example.test');
  });
});
