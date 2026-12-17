// SPDX-License-Identifier: Apache-2.0
// The OAuth end-to-end suite (P5-08): the MCP TypeScript SDK's own client (`@modelcontextprotocol/client`) connects to
// a workspace through the real app, the real consent page, the fake identity provider and the fake marketplace. The
// SDK does the discovery, registration, PKCE, token exchange, refresh and retry on 401; this file only plays the
// person (signing in, approving) and the clock. See docs/dev/testing.md and docs/reference/compatibility.md.
import {
  auth,
  Client,
  type OAuthClientMetadata,
  type OAuthClientProvider,
  type OAuthDiscoveryState,
  type StoredOAuthClientInformation,
  type StoredOAuthTokens,
  StreamableHTTPClientTransport,
  UnauthorizedError,
} from '@modelcontextprotocol/client';
import { describe, expect, it } from 'vitest';
import { textOf } from '../helpers.ts';
import { CLIENT_ID, defaultDoc, field, ORIGIN, type Scene, scene } from '../oauth-harness.ts';

const MCP_URL = `${ORIGIN}/w/harbor-lane/mcp`;
const LOOPBACK_REDIRECT = 'http://127.0.0.1:8765/callback';
const HOUR = 3_600_000;

/** An `OAuthClientProvider` that keeps everything in memory and records what the SDK asked of it. */
class MemoryProvider implements OAuthClientProvider {
  info: StoredOAuthClientInformation | undefined;
  stored: StoredOAuthTokens | undefined;
  verifier = '';
  discovery: OAuthDiscoveryState | undefined;
  authorizationUrl: URL | undefined;
  readonly invalidated: string[] = [];
  readonly redirectUrl = LOOPBACK_REDIRECT;

  clientMetadataUrl?: string;

  constructor(
    readonly clientMetadata: OAuthClientMetadata,
    metadataUrl?: string,
  ) {
    if (metadataUrl !== undefined) this.clientMetadataUrl = metadataUrl;
  }

  clientInformation() {
    return this.info;
  }
  saveClientInformation(i: StoredOAuthClientInformation) {
    this.info = i;
  }
  tokens() {
    return this.stored;
  }
  saveTokens(t: StoredOAuthTokens) {
    this.stored = t;
  }
  redirectToAuthorization(url: URL) {
    this.authorizationUrl = url;
  }
  saveCodeVerifier(v: string) {
    this.verifier = v;
  }
  codeVerifier() {
    return this.verifier;
  }
  saveDiscoveryState(s: OAuthDiscoveryState) {
    this.discovery = s;
  }
  discoveryState() {
    return this.discovery;
  }
  state() {
    return 'sdk-state-1';
  }
  invalidateCredentials(scope: 'all' | 'client' | 'tokens' | 'verifier' | 'discovery') {
    this.invalidated.push(scope);
    if (scope === 'all' || scope === 'tokens') this.stored = undefined;
    if (scope === 'all' || scope === 'client') this.info = undefined;
  }
}

/** The standard scene, with the client's document naming the loopback redirect the SDK client uses. */
async function sdkScene(): Promise<Scene> {
  const s = await scene();
  s.clients.set(CLIENT_ID, defaultDoc(CLIENT_ID, { redirect_uris: [LOOPBACK_REDIRECT] }));
  return s;
}

const publicMetadata = (extra: Partial<OAuthClientMetadata> = {}): OAuthClientMetadata => ({
  client_name: 'Harbor Notes',
  redirect_uris: [LOOPBACK_REDIRECT],
  grant_types: ['authorization_code', 'refresh_token'],
  response_types: ['code'],
  token_endpoint_auth_method: 'none',
  ...extra,
});

/** A fetch that goes straight to the app and keeps a log of what the SDK asked for. */
function wire(s: Scene) {
  const log: Array<{ method: string; path: string; grant?: string; status: number }> = [];
  const fetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const req = input instanceof Request ? input : new Request(String(input), init);
    const url = new URL(req.url);
    const body = req.method === 'POST' ? await req.clone().text() : '';
    const res = await s.p.app.request(req);
    const grant = new URLSearchParams(body).get('grant_type') ?? undefined;
    log.push({
      method: req.method,
      path: url.pathname,
      ...(grant === undefined ? {} : { grant }),
      status: res.status,
    });
    return res;
  };
  return { fetch, log };
}

const connectWith = (provider: OAuthClientProvider, fetch: ReturnType<typeof wire>['fetch']) => {
  const transport = new StreamableHTTPClientTransport(new URL(MCP_URL), { authProvider: provider, fetch });
  return { transport, client: new Client({ name: 'sdk-e2e', version: '0.0.0' }) };
};

/** The person: opens the authorization URL the SDK produced, signs in (already), approves, returns code and iss. */
async function approve(s: Scene, url: URL): Promise<URLSearchParams> {
  const page = await s.ada.fetch(`${url.pathname}${url.search}`);
  expect(page.status, `${url.href} => ${page.text.replace(/<[^>]+>/g, ' ').slice(0, 400)}`).toBe(200);
  const post = await s.ada.fetch('/oauth/authorize', {
    method: 'POST',
    form: { _csrf: field(page.text, '_csrf'), request: field(page.text, 'request'), decision: 'approve' },
  });
  expect(post.status).toBe(303);
  const back = new URL(post.location ?? '');
  expect(`${back.origin}${back.pathname}`).toBe(LOOPBACK_REDIRECT);
  return back.searchParams;
}

/** First connection: the 401, the SDK's discovery and registration, the consent, the token exchange, the reconnect. */
async function connect(s: Scene, provider: MemoryProvider, w: ReturnType<typeof wire>): Promise<Client> {
  const first = connectWith(provider, w.fetch);
  await expect(first.client.connect(first.transport)).rejects.toBeInstanceOf(UnauthorizedError);
  const url = provider.authorizationUrl;
  if (url === undefined) throw new Error('the SDK did not ask for an authorization');
  const back = await approve(s, url);
  expect(back.get('state')).toBe('sdk-state-1');
  await first.transport.finishAuth(back);
  const second = connectWith(provider, w.fetch);
  await second.client.connect(second.transport);
  return second.client;
}

const whoami = async (client: Client): Promise<string> =>
  textOf(await client.callTool({ name: 'whoami', arguments: { probe: false } }));

describe('the SDK client, CIMD, public client', () => {
  it('connects, calls tools, refreshes on an expired access token, and is cut off by revocation', async () => {
    const s = await sdkScene();
    const w = wire(s);
    // The unauthenticated request: 401 and a pointer to the protected resource metadata.
    const bare = await s.p.request('/w/harbor-lane/mcp', {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: '{}',
    });
    expect(bare.status).toBe(401);
    expect(bare.headers.get('www-authenticate')).toContain(
      `resource_metadata="${ORIGIN}/.well-known/oauth-protected-resource/w/harbor-lane/mcp"`,
    );

    const provider = new MemoryProvider(publicMetadata(), CLIENT_ID);
    const client = await connect(s, provider, w);

    // Discovery, CIMD (no registration request), authorization-code exchange with PKCE.
    expect(provider.info?.client_id).toBe(CLIENT_ID);
    expect(w.log.some((l) => l.path === '/oauth/register')).toBe(false);
    expect(w.log.filter((l) => l.path.startsWith('/.well-known/')).length).toBeGreaterThanOrEqual(2);
    expect(w.log.find((l) => l.path === '/oauth/token')?.grant).toBe('authorization_code');
    expect(provider.authorizationUrl?.searchParams.get('code_challenge_method')).toBe('S256');
    expect(provider.authorizationUrl?.searchParams.get('resource')).toBe(MCP_URL);
    expect(provider.stored?.access_token).toMatch(/^mbo_/);
    expect(provider.stored?.refresh_token).toMatch(/^mbr_/);
    expect(s.clients.fetched).toEqual([CLIENT_ID]);

    // tools/list and a real tool call, answered by the fake marketplace as Ada.
    const tools = (await client.listTools()).tools.map((t) => t.name);
    expect(tools).toContain('whoami');
    expect(tools).toContain('search_orders');
    const orders = await client.callTool({ name: 'search_orders', arguments: {} });
    expect(orders.isError).not.toBe(true);
    expect(await whoami(client)).toContain('harbor');

    // The access token runs out: the next call gets a 401, the SDK refreshes by itself and retries.
    const before = provider.stored;
    s.p.clock.advance(HOUR + 1_000);
    const mark = w.log.length;
    expect(await whoami(client)).toContain('harbor');
    const after = w.log.slice(mark).filter((l) => l.path === '/oauth/token');
    expect(after.map((l) => [l.grant, l.status])).toEqual([['refresh_token', 200]]);
    expect(provider.stored?.access_token).not.toBe(before?.access_token);
    expect(provider.stored?.refresh_token).not.toBe(before?.refresh_token);

    // Revocation (RFC 7009) of the refresh token by the client; the device is gone, the next call cannot continue.
    const revoked = await s.p.request('/oauth/revoke', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: CLIENT_ID,
        token: provider.stored?.refresh_token ?? '',
        token_type_hint: 'refresh_token',
      }).toString(),
    });
    expect(revoked.status).toBe(200);
    const stale = provider.stored?.access_token;
    await expect(whoami(client)).rejects.toBeInstanceOf(UnauthorizedError);
    // The SDK dropped its dead tokens and asked the person to connect again.
    expect(provider.invalidated).toContain('tokens');
    expect(provider.stored?.access_token).not.toBe(stale);
    const direct = await s.p.mcp('/w/harbor-lane/mcp', stale ?? '', {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/list',
    });
    expect(direct.status).toBe(401);
  });

  it('two concurrent refreshes with one refresh token get the same pair; reuse after the grace window revokes the family', async () => {
    const s = await sdkScene();
    const w = wire(s);
    const provider = new MemoryProvider(publicMetadata(), CLIENT_ID);
    await connect(s, provider, w);
    const t0 = provider.stored as StoredOAuthTokens;
    const twin = new MemoryProvider(publicMetadata(), CLIENT_ID);
    twin.info = provider.info;
    twin.stored = { ...t0 };
    twin.discovery = provider.discovery;

    // Two SDK instances, one refresh token, at the same moment (a tab and a background process).
    const options = { serverUrl: MCP_URL, fetchFn: w.fetch };
    const [a, b] = await Promise.all([auth(provider, options), auth(twin, options)]);
    expect([a, b]).toEqual(['AUTHORIZED', 'AUTHORIZED']);
    expect(provider.stored?.refresh_token).toBeDefined();
    expect(provider.stored?.access_token).toBe(twin.stored?.access_token);
    expect(provider.stored?.refresh_token).toBe(twin.stored?.refresh_token);
    expect(provider.stored?.refresh_token).not.toBe(t0.refresh_token);

    // After the grace window, the first refresh token is a replay: refused, and the family goes with it.
    s.p.clock.advance(31_000);
    const replayer = new MemoryProvider(publicMetadata(), CLIENT_ID);
    replayer.info = provider.info;
    replayer.stored = { ...t0 };
    replayer.discovery = provider.discovery;
    // The SDK treats invalid_grant as "start over": it drops the tokens and asks for a new authorization.
    expect(await auth(replayer, options)).toBe('REDIRECT');
    expect(replayer.invalidated).toContain('tokens');
    const live = provider.stored?.refresh_token ?? '';
    const dead = await s.p.request('/oauth/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        client_id: CLIENT_ID,
        refresh_token: live,
      }).toString(),
    });
    expect(dead.status).toBe(400);
    expect(((await dead.json()) as { error: string }).error).toBe('invalid_grant');
    const actions = (await s.p.storage.audit.list({ limit: 100 })).items.map((r) => r.action);
    expect(actions).toContain('oauth.replay');
  });

  it('a second, different SDK client registered through its own document gets its own device', async () => {
    const s = await sdkScene();
    const other = 'https://client.example.test/other.json';
    s.clients.set(
      other,
      defaultDoc(other, { redirect_uris: [LOOPBACK_REDIRECT], client_name: 'Harbor Reader' }),
    );
    const w = wire(s);
    const a = new MemoryProvider(publicMetadata(), CLIENT_ID);
    const b = new MemoryProvider(publicMetadata({ client_name: 'Harbor Reader' }), other);
    await connect(s, a, w);
    await connect(s, b, w);
    const devices = (await s.p.storage.tokens.list({ limit: 50 })).items.filter((t) => t.kind === 'device');
    expect(devices.length).toBeGreaterThanOrEqual(2);
    expect(a.stored?.access_token).not.toBe(b.stored?.access_token);
  });
});

describe('the SDK client, DCR', () => {
  it('does not register while the owner switch is off, and falls back to a clear failure', async () => {
    const s = await sdkScene();
    const w = wire(s);
    const provider = new MemoryProvider(publicMetadata());
    const c = connectWith(provider, w.fetch);
    await expect(c.client.connect(c.transport)).rejects.toThrow();
    expect(provider.authorizationUrl).toBeUndefined();
    expect(await s.p.storage.oauth.clients.byClientId(provider.info?.client_id ?? 'none')).toBeUndefined();
  });

  it('registers a confidential client when the switch is on, then connects, refreshes and is revoked', async () => {
    const s = await sdkScene();
    await s.p.storage.settings.set('oauth.dcr', 'on');
    const w = wire(s);
    const provider = new MemoryProvider(
      publicMetadata({ token_endpoint_auth_method: 'client_secret_basic' }),
    );
    const client = await connect(s, provider, w);
    expect(w.log.some((l) => l.path === '/oauth/register' && l.status === 201)).toBe(true);
    expect(provider.info?.client_id).toMatch(/^dcr_/);
    expect(provider.info?.client_secret).toMatch(/^mbs_/);
    expect(await whoami(client)).toContain('harbor');

    s.p.clock.advance(HOUR + 1_000);
    const mark = w.log.length;
    expect(await whoami(client)).toContain('harbor');
    expect(
      w.log
        .slice(mark)
        .filter((l) => l.path === '/oauth/token')
        .map((l) => l.grant),
    ).toEqual(['refresh_token']);

    // Wrong secret: the client is not authenticated, whatever else it presents.
    const wrong = await s.p.request('/oauth/token', {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        authorization: `Basic ${btoa(`${provider.info?.client_id}:not-the-secret`)}`,
      },
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: provider.stored?.refresh_token ?? '',
      }).toString(),
    });
    expect(wrong.status).toBe(401);

    // The owner turns DCR off: the connected client keeps working, nobody new can register.
    await s.p.storage.settings.set('oauth.dcr', 'off');
    expect(await whoami(client)).toContain('harbor');
    const again = await s.p.request('/oauth/register', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ redirect_uris: [LOOPBACK_REDIRECT] }),
    });
    expect(again.status).toBe(404);

    // Revoke from the panel side: the device is revoked in storage, and the next call fails for the client.
    const device = (await s.p.storage.tokens.list({ limit: 50 })).items.find(
      (t) => t.kind === 'device' && t.name !== 'laptop' && t.revokedAt === undefined,
    );
    expect(device).toBeDefined();
    await s.p.storage.tokens.revoke(device?.id ?? '', s.p.clock.now());
    await expect(whoami(client)).rejects.toBeInstanceOf(UnauthorizedError);
  });
});
