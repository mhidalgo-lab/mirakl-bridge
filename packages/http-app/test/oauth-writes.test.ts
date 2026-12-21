// SPDX-License-Identifier: Apache-2.0
// The write scope of OAuth (ADR-0024 with ADR-0023): `mirakl:write` is asked for by the client and granted only by an
// unticked box on the consent page, never remembered; the token's scope says what it may do; a read-only token that
// calls a write tool gets 403 insufficient_scope so the client authorizes again.
import { hashToken } from '@mirakl-bridge/auth';
import { describe, expect, it } from 'vitest';
import { rpc, WRITES_ON } from './helpers.ts';
import { authorizePath, exchange, field, grant, ORIGIN, pkce, refresh, scene } from './oauth-harness.ts';

const BOTH = 'mirakl:read mirakl:write';
const TOOL = 'confirm_order_shipment';
const ON = { config: { writes: WRITES_ON }, writes: true as const };

async function consentPage(s: Awaited<ReturnType<typeof scene>>, scope?: string): Promise<string> {
  const { challenge } = await pkce();
  const page = await s.ada.fetch(authorizePath(challenge, scope === undefined ? {} : { scope }));
  expect(page.status).toBe(200);
  return page.text;
}

const toolNames = async (s: Awaited<ReturnType<typeof scene>>, access: string): Promise<string[]> => {
  const r = await s.p.mcp('/w/harbor-lane/mcp', access, rpc('tools/list'));
  const text = await r.text();
  const body = text.startsWith('{') ? text : (/data: (.*)/.exec(text)?.[1] ?? '{}');
  return ((JSON.parse(body) as { result?: { tools?: Array<{ name: string }> } }).result?.tools ?? []).map(
    (t) => t.name,
  );
};

describe('the consent box for writes', () => {
  it('is shown, unticked, only when the client asked for the scope and every switch allows writes', async () => {
    const s = await scene(ON);
    const asked = await consentPage(s, BOTH);
    expect(asked).toContain('Also allow changes (experimental writes, each approved by you)');
    expect(asked).toContain('name="allow_writes"');
    expect(asked).not.toMatch(/name="allow_writes"[^>]*checked/);
    expect(await consentPage(s, 'mirakl:read')).not.toContain('allow_writes');
    expect(await consentPage(s)).not.toContain('allow_writes');
  });

  it.each([
    ['the deployment', { config: { writes: { ...WRITES_ON, enabled: false } }, writes: true as const }],
    ['the workspace', { config: { writes: WRITES_ON }, writes: { workspace: false } }],
    ['the acknowledgement', { config: { writes: WRITES_ON }, writes: { experimental: false } }],
    ['the grant', { config: { writes: WRITES_ON }, writes: { grant: false } }],
    ['no write setting at all', {}],
  ])('is not shown when %s does not allow writes', async (_name, o) => {
    const s = await scene(o);
    expect(await consentPage(s, BOTH)).not.toContain('allow_writes');
  });
});

describe('the write scope in the tokens', () => {
  it('a ticked box makes a write token: scope in the response, write tools listed, refresh keeps it', async () => {
    const s = await scene(ON);
    const g = await grant(s.ada, { scope: BOTH, allowWrites: true });
    const first = await exchange(s.p, g);
    expect(first.json['scope']).toBe(BOTH);
    const access = String(first.json['access_token']);
    const row = await s.p.storage.oauth.access(await hashToken(access), 'harbor-lane', s.p.clock.now());
    expect(row?.token.writes).toBe(true);
    expect(await toolNames(s, access)).toContain(TOOL);

    const next = await refresh(s.p, String(first.json['refresh_token']));
    expect(next.status).toBe(200);
    expect(next.json['scope']).toBe(BOTH);
    expect(await toolNames(s, String(next.json['access_token']))).toContain(TOOL);
    const audit = (await s.p.storage.audit.list({ limit: 100 })).items.map((r) => r.action);
    expect(audit).toContain('oauth.consent_writes');
  });

  it('an unticked box, or a box nobody asked for, makes a read-only token that never upgrades', async () => {
    const s = await scene(ON);
    const unticked = await exchange(s.p, await grant(s.ada, { scope: BOTH }));
    expect(unticked.json['scope']).toBe('mirakl:read');
    const access = String(unticked.json['access_token']);
    expect(await toolNames(s, access)).not.toContain(TOOL);
    // A refresh that asks for more does not get it.
    const next = await refresh(s.p, String(unticked.json['refresh_token']), { scope: BOTH });
    expect(next.json['scope']).toBe('mirakl:read');
    expect(await toolNames(s, String(next.json['access_token']))).not.toContain(TOOL);

    // A ticked box without the scope in the request counts for nothing.
    const forged = await exchange(s.p, await grant(s.ada, { allowWrites: true }));
    expect(forged.json['scope']).toBe('mirakl:read');
    const row = await s.p.storage.oauth.access(
      await hashToken(String(forged.json['access_token'])),
      'harbor-lane',
      s.p.clock.now(),
    );
    expect(row?.token.writes).toBe(false);
  });

  it('is never remembered: the next consent is unticked and replaces the write device', async () => {
    const s = await scene(ON);
    const one = await exchange(s.p, await grant(s.ada, { scope: BOTH, allowWrites: true }));
    expect(one.json['scope']).toBe(BOTH);
    expect(await consentPage(s, BOTH)).not.toMatch(/name="allow_writes"[^>]*checked/);
    const two = await exchange(s.p, await grant(s.ada, { scope: BOTH }));
    expect(two.json['scope']).toBe('mirakl:read');
    const old = await s.p.storage.oauth.access(
      await hashToken(String(one.json['access_token'])),
      'harbor-lane',
      s.p.clock.now(),
    );
    expect(old).toBeUndefined();
  });

  it('ignores a ticked box when the switches were turned off after the page was made', async () => {
    const s = await scene(ON);
    const { challenge, verifier } = await pkce();
    const page = await s.ada.fetch(authorizePath(challenge, { scope: BOTH }));
    await s.p.storage.grants.update(s.seeded.grantId, { writes: false });
    const post = await s.ada.fetch('/oauth/authorize', {
      method: 'POST',
      form: {
        _csrf: field(page.text, '_csrf'),
        request: field(page.text, 'request'),
        decision: 'approve',
        allow_writes: '1',
      },
    });
    const code = new URL(post.location ?? 'x://none').searchParams.get('code') ?? '';
    const t = await exchange(s.p, { code, verifier, location: post.location ?? '' });
    expect(t.json['scope']).toBe('mirakl:read');
  });
});

describe('a read-only OAuth token that calls a write tool', () => {
  const call = (s: Awaited<ReturnType<typeof scene>>, access: string, name: string) =>
    s.p.mcp('/w/harbor-lane/mcp', access, rpc('tools/call', { name, arguments: { order_id: 'ORD-1002-A' } }));

  it('gets 403 insufficient_scope naming both scopes, and nothing is sent upstream', async () => {
    const s = await scene(ON);
    const t = await exchange(s.p, await grant(s.ada, { scope: BOTH }));
    const res = await call(s, String(t.json['access_token']), TOOL);
    expect(res.status).toBe(403);
    const challenge = res.headers.get('www-authenticate') ?? '';
    expect(challenge).toContain('error="insufficient_scope"');
    expect(challenge).toContain('scope="mirakl:read mirakl:write"');
    expect(challenge).toContain(
      `resource_metadata="${ORIGIN}/.well-known/oauth-protected-resource/w/harbor-lane/mcp"`,
    );
    expect(s.p.fake.requests.filter((r) => r.method !== 'GET')).toHaveLength(0);
  });

  it('gets the normal not-found for an unknown tool, and for a write tool when a switch is off', async () => {
    const s = await scene(ON);
    const t = await exchange(s.p, await grant(s.ada, { scope: BOTH }));
    const access = String(t.json['access_token']);
    expect((await call(s, access, 'no_such_tool')).status).not.toBe(403);
    // update_offers is for sellers: on this operator workspace a new consent would not offer it either.
    expect((await call(s, access, 'update_offers')).status).not.toBe(403);

    const off = await scene({ config: { writes: WRITES_ON }, writes: { workspace: false } });
    const t2 = await exchange(off.p, await grant(off.ada));
    expect((await call(off, String(t2.json['access_token']), TOOL)).status).not.toBe(403);
  });

  it('is not used for a device token, which gets the normal not-found', async () => {
    const s = await scene({ config: { writes: WRITES_ON }, writes: { token: false } });
    const res = await s.p.mcp(
      '/w/harbor-lane/mcp',
      s.seeded.token,
      rpc('tools/call', { name: TOOL, arguments: {} }),
    );
    expect(res.status).not.toBe(403);
  });
});
