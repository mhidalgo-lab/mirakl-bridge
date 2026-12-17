// SPDX-License-Identifier: Apache-2.0
// OAuth for MCP clients on the Worker (P5-08, ADR-0023), under workerd on D1: the Worker's own boot (`bootRuntime`:
// settings parsing with MB_OAUTH and the OIDC variables, migrations including 4, the D1 storage) serving discovery,
// authorize, consent, token, an MCP call, refresh, grace, replay and revocation. The person signs in through the fake
// identity provider with a cookie jar, as in the Node suites; the HTTP client is driven directly (the SDK client has its
// own end-to-end suite in packages/http-app/test/e2e). The fake marketplace and the fake client-metadata host replace
// the network.
import { env } from 'cloudflare:workers';
import { hashToken } from '@mirakl-bridge/auth';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  FAKE_CLIENT_ID,
  FAKE_CLIENT_SECRET,
  FAKE_ISSUER,
} from '../../../packages/auth/test/harness/fake-idp.ts';
import { FakeMirakl } from '../../../packages/core/test/harness/index.ts';
import {
  authorizePath,
  CLIENT_ID,
  defaultDoc,
  FakeClients,
  field,
  params,
  pkce,
  REDIRECT,
} from '../../../packages/http-app/test/oauth-harness.ts';
import {
  Browser,
  FakeIdp,
  type FakePerson,
  type Panel,
} from '../../../packages/http-app/test/panel-harness.ts';
import { bootRuntime, type WorkerRuntime } from '../src/boot.ts';
import type { WorkerEnv } from '../src/env.ts';
import { PUBLIC_URL, rpcResult, type SeededWorld, seedWorld } from './world.ts';

const DANA: FakePerson = { sub: 'sub-dana', email: 'dana@example.test', name: 'Dana' };
const HOUR = 3_600_000;

let world: SeededWorld;
let runtime: WorkerRuntime;
let workerEnv: WorkerEnv;
let idp: FakeIdp;
let now = Date.now();
const fake = new FakeMirakl();
const clients = new FakeClients();

const ctx = { waitUntil: (_p: Promise<unknown>) => undefined };

/** The Worker's own `fetch` path minus the platform's edge: the app of a booted runtime. */
const send = (path: string, init: RequestInit = {}): Promise<Response> => {
  const headers = new Headers(init.headers);
  headers.set('cf-connecting-ip', '203.0.113.7');
  return Promise.resolve(
    runtime.app.fetch(new Request(`${PUBLIC_URL}${path}`, { ...init, headers }), workerEnv, ctx),
  );
};

beforeAll(async () => {
  world = await seedWorld(now);
  clients.set(CLIENT_ID, defaultDoc());
  idp = new FakeIdp({ now: () => now });
  workerEnv = {
    ...(env as unknown as WorkerEnv),
    MB_TEST_MODE: 'true',
    MB_OAUTH: 'true',
    MB_OIDC_ISSUER: FAKE_ISSUER,
    MB_OIDC_CLIENT_ID: FAKE_CLIENT_ID,
    MB_OIDC_CLIENT_SECRET: FAKE_CLIENT_SECRET,
  } as WorkerEnv;
  runtime = await bootRuntime(workerEnv, {
    fetch: fake.fetch,
    identityFetch: idp.fetch,
    clock: { now: () => now },
  });
});

afterEach(() => vi.restoreAllMocks());

/** The client-metadata host is the only other outbound address: it answers from the fake. */
function mockClientHost(): void {
  const real = globalThis.fetch;
  vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url.startsWith('https://client.example.test/')) return clients.fetch(url, init ?? {});
    return real(input, init);
  });
}

const form = (fields: Record<string, string>): RequestInit => ({
  method: 'POST',
  headers: { 'content-type': 'application/x-www-form-urlencoded' },
  body: new URLSearchParams(fields).toString(),
});
const tokenCall = async (fields: Record<string, string>) => {
  const res = await send('/oauth/token', form(fields));
  return { status: res.status, json: (await res.json()) as Record<string, string> };
};
const whoami = async (access: string) => {
  const res = await send(`/w/${world.slug}/mcp`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${access}`,
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'whoami', arguments: { probe: false } },
    }),
  });
  return { status: res.status, body: res.status === 200 ? await rpcResult(res) : undefined, res };
};

describe('OAuth on the Worker (workerd + D1)', () => {
  it('boots with migration 4 and OAuth switched on by the Worker settings', async () => {
    expect(runtime.config.app.oauth?.enabled).toBe(true);
    const tables = await (
      env as unknown as {
        DB: { prepare(s: string): { all(): Promise<{ results: Array<{ name: string }> }> } };
      }
    ).DB.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'oauth_%'").all();
    expect(tables.results.map((r) => r.name).sort()).toEqual(
      expect.arrayContaining(['oauth_clients', 'oauth_codes', 'oauth_tokens']),
    );
    const as = await send('/.well-known/oauth-authorization-server');
    expect(as.status).toBe(200);
    expect(((await as.json()) as { issuer: string }).issuer).toBe(PUBLIC_URL);
    const prm = await send(`/.well-known/oauth-protected-resource/w/${world.slug}/mcp`);
    expect(prm.status).toBe(200);
    const bare = await send(`/w/${world.slug}/mcp`, { method: 'POST', body: '{}' });
    expect(bare.status).toBe(401);
    expect(bare.headers.get('www-authenticate')).toContain('resource_metadata=');
  });

  it('runs authorize, consent, token, an MCP call, refresh with grace, replay and revocation', async () => {
    mockClientHost();
    const panelLike = { request: send, idp, seen: [] as string[] } as unknown as Panel;
    const dana = new Browser(panelLike);
    // Sign in through the identity provider the Worker's settings name; the person exists, so the identity binds.
    const signedIn = await dana.signIn('oidc', DANA);
    expect(signedIn.status).toBe(303);
    expect(dana.session).toBeDefined();

    const { verifier, challenge } = await pkce();
    const page = await dana.fetch(
      authorizePath(challenge, { resource: `${PUBLIC_URL}/w/${world.slug}/mcp` }),
    );
    expect(page.status).toBe(200);
    const post = await dana.fetch('/oauth/authorize', {
      method: 'POST',
      form: { _csrf: field(page.text, '_csrf'), request: field(page.text, 'request'), decision: 'approve' },
    });
    expect(post.status).toBe(303);
    const code = params(post.location).get('code') ?? '';
    expect(post.location?.startsWith(REDIRECT)).toBe(true);
    expect(code).toMatch(/^mbc_/);

    const first = await tokenCall({
      grant_type: 'authorization_code',
      client_id: CLIENT_ID,
      code,
      redirect_uri: REDIRECT,
      code_verifier: verifier,
    });
    expect(first.status).toBe(200);
    const access1 = first.json['access_token'] as string;
    const refresh1 = first.json['refresh_token'] as string;

    // A real tool call as Dana, against the fake marketplace, with the OAuth access token.
    const call = await whoami(access1);
    expect(call.status).toBe(200);
    expect(JSON.stringify(call.body)).toContain('harbor');

    // Two concurrent refreshes: the same pair (grace), each in its own request context on D1.
    const [a, b] = await Promise.all(
      [0, 1].map(() =>
        tokenCall({ grant_type: 'refresh_token', client_id: CLIENT_ID, refresh_token: refresh1 }),
      ),
    );
    expect([a?.status, b?.status]).toEqual([200, 200]);
    expect(b?.json).toEqual(a?.json);
    const access2 = a?.json['access_token'] as string;
    const refresh2 = a?.json['refresh_token'] as string;
    expect((await whoami(access2)).status).toBe(200);

    // The access token expires: 401 on the endpoint; the refresh token still gets a new pair.
    now += HOUR + 1_000;
    expect((await whoami(access2)).status).toBe(401);
    const third = await tokenCall({
      grant_type: 'refresh_token',
      client_id: CLIENT_ID,
      refresh_token: refresh2,
    });
    expect(third.status).toBe(200);
    expect((await whoami(third.json['access_token'] as string)).status).toBe(200);

    // Past the grace window the first refresh token is a replay: the whole family is revoked.
    const replay = await tokenCall({
      grant_type: 'refresh_token',
      client_id: CLIENT_ID,
      refresh_token: refresh1,
    });
    expect(replay.status).toBe(400);
    expect(replay.json['error']).toBe('invalid_grant');
    expect((await whoami(third.json['access_token'] as string)).status).toBe(401);
    const actions = (await runtime.storage.audit.list({ limit: 100 })).items.map((r) => r.action);
    expect(actions).toEqual(expect.arrayContaining(['oauth.consent', 'oauth.code', 'oauth.replay']));
  });

  it('revokes a token on request, and the next call is 401', async () => {
    mockClientHost();
    const dana = new Browser({ request: send, idp, seen: [] as string[] } as unknown as Panel);
    await dana.signIn('oidc', DANA);
    const { verifier, challenge } = await pkce();
    const page = await dana.fetch(
      authorizePath(challenge, { resource: `${PUBLIC_URL}/w/${world.slug}/mcp` }),
    );
    const post = await dana.fetch('/oauth/authorize', {
      method: 'POST',
      form: { _csrf: field(page.text, '_csrf'), request: field(page.text, 'request'), decision: 'approve' },
    });
    const t = await tokenCall({
      grant_type: 'authorization_code',
      client_id: CLIENT_ID,
      code: params(post.location).get('code') ?? '',
      redirect_uri: REDIRECT,
      code_verifier: verifier,
    });
    const access = t.json['access_token'] as string;
    expect((await whoami(access)).status).toBe(200);
    const rev = await send(
      '/oauth/revoke',
      form({ client_id: CLIENT_ID, token: t.json['refresh_token'] as string }),
    );
    expect(rev.status).toBe(200);
    expect((await whoami(access)).status).toBe(401);
    expect(await runtime.storage.oauth.access(await hashToken(access), world.slug, now)).toBeUndefined();
  });
});
