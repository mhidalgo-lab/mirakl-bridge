// SPDX-License-Identifier: Apache-2.0
// A fake identity provider for tests (ADR-0022): one in-process `fetch` that answers as Google, GitHub, a generic OpenID
// Connect issuer on a loopback address and the Cloudflare Access certs endpoint, with a switch for every refusal.
// Nothing here touches the network. The browser's step at the provider is `authorize(url)`. Invented people only
// (example.com addresses, the "Harbor Lane Market" world).
import type { FetchLike } from '@mirakl-bridge/core';
import { exportJWK, generateKeyPair, type JWK, SignJWT } from 'jose';

export const FAKE_ISSUER: string = 'http://127.0.0.1:9100';
export const FAKE_CLIENT_ID: string = 'harbor-lane-panel';
export const FAKE_CLIENT_SECRET: string = 'fake-client-secret-0123456789abcdef';
export const FAKE_TEAM: string = 'harbor-lane';
export const FAKE_AUD: string = 'a'.repeat(64);

export interface FakePerson {
  sub: string;
  email: string;
  name?: string;
  emailVerified?: boolean | 'true';
  hd?: string;
  /** Seconds since the epoch. */
  authTime?: number;
  githubId?: number;
  amr?: string[];
  acr?: string;
}

export interface Switches {
  /** ID token claim overrides, or `null` to drop a claim. */
  iss?: string;
  aud?: string | string[];
  azp?: string;
  nonce?: string | null;
  /** Seconds from now until `exp`; negative = already expired. */
  expiresIn?: number;
  /** Seconds before now for `iat`. */
  issuedAgo?: number;
  alg?: 'ES256' | 'HS256' | 'none';
  /** `kid` in the token header; default is the current key's. */
  kid?: string;
  /** The token endpoint answers this status with an OAuth error body. */
  tokenError?: number;
  /** Responses larger than the cap / a redirect / a slow answer, for the endpoints named. */
  oversized?: 'jwks' | 'token' | 'discovery' | 'userinfo' | 'github-user';
  redirect?: 'jwks' | 'token' | 'discovery' | 'github-user';
  delayMs?: number;
  /** Omit the email from the ID token (and from userinfo). */
  noEmail?: boolean;
  /** Serve the email through `userinfo` instead of the ID token. */
  emailViaUserinfo?: boolean;
  userinfoSub?: string;
  /** GitHub. */
  githubNoPrimary?: boolean;
  githubPrimaryUnverified?: boolean;
  githubPrimaryUppercase?: boolean;
  /** Put the issuer's `iss` callback parameter in the authorization response. */
  callbackIss?: string;
  /**
   * Never report `auth_time`, even when the request forced a fresh login (an IdP that ignores `max_age`, a Google
   * project without the setting). Without this the generic issuer puts it in every ID token, as many do.
   */
  noAuthTime?: boolean;
  /** Cloudflare Access assertion claim overrides. */
  accessType?: string;
  accessNoEmail?: boolean;
  /** Cloudflare Access `get-identity`: seconds since the login (default 0), or a way it fails. */
  accessLoginAgo?: number;
  accessIdentity?: 'error' | 'no-iat' | 'other-email' | 'server-error' | 'redirect' | 'junk';
  /** `amr` of the `get-identity` answer. */
  accessIdentityAmr?: string[];
}

export interface Recorded {
  readonly method: string;
  readonly url: string;
  readonly body: string;
  readonly headers: Readonly<Record<string, string>>;
}

const b64 = (s: string): string => btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const json = (v: unknown, status = 200, headers: Record<string, string> = {}): Response =>
  new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json', ...headers } });

async function pkceS256(verifier: string): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
  let bin = '';
  for (const x of d) bin += String.fromCharCode(x);
  return b64(bin);
}

interface Grant {
  person: FakePerson;
  clientId: string;
  redirectUri: string;
  challenge: string;
  nonce: string | undefined;
  which: 'oidc' | 'google' | 'github';
  /** The request carried `max_age=0`: a real IdP then authenticates again and reports `auth_time`. */
  forced: boolean;
  /** The request named `auth_time` in `claims`: a Google project with the setting enabled then reports it. */
  asked: boolean;
}

interface KeyPair {
  kid: string;
  privateKey: CryptoKey;
  jwk: JWK;
}

export class FakeIdp {
  readonly requests: Recorded[] = [];
  readonly switches: Switches = {};
  person: FakePerson = { sub: 'sub-ada', email: 'ada@example.com', name: 'Ada Harbor' };
  #now: () => number;
  #keys: KeyPair[] = [];
  #rsa: KeyPair | undefined;
  #grants = new Map<string, Grant>();
  #tokens = new Map<string, Grant>();
  #n = 0;
  #team: string;
  #aud: string;
  #issuer: string;

  constructor(options: { now?: () => number; team?: string; aud?: string; issuer?: string } = {}) {
    this.#now = options.now ?? Date.now;
    this.#issuer = options.issuer ?? FAKE_ISSUER;
    this.#team = options.team ?? FAKE_TEAM;
    this.#aud = options.aud ?? FAKE_AUD;
  }

  reset(): void {
    this.requests.length = 0;
    for (const k of Object.keys(this.switches)) delete (this.switches as Record<string, unknown>)[k];
    this.#grants.clear();
    this.#tokens.clear();
  }

  async #newKey(alg: 'ES256' | 'RS256'): Promise<KeyPair> {
    const { privateKey, publicKey } =
      alg === 'ES256'
        ? await generateKeyPair('ES256', { extractable: true })
        : await generateKeyPair('RS256', { modulusLength: 2048, extractable: true });
    const kid = `k${++this.#n}-${alg}`;
    const jwk = { ...(await exportJWK(publicKey)), kid, alg, use: 'sig' };
    return { kid, privateKey, jwk };
  }

  async #current(): Promise<KeyPair> {
    if (this.#keys.length === 0) this.#keys.push(await this.#newKey('ES256'));
    return this.#keys[this.#keys.length - 1] as KeyPair;
  }

  /** Key rotation: a new signing key; `keepOld` keeps the previous one published. */
  async rotateKeys(keepOld = false): Promise<void> {
    const next = await this.#newKey('ES256');
    this.#keys = keepOld ? [...this.#keys, next] : [next];
  }

  /** The key the next token is signed with (also publishes it on first use). */
  async currentKid(): Promise<string> {
    return (await this.#current()).kid;
  }

  /** Signs a token with a key that is never published (an unknown `kid`). */
  async #unpublished(): Promise<KeyPair> {
    return this.#newKey('ES256');
  }

  // ---------------------------------------------------------------------------------------------- the browser's step

  /** The user logs in at the provider: returns the callback URL the browser is sent back to. */
  async authorize(authorizationUrl: string, person: FakePerson = this.person): Promise<string> {
    const u = new URL(authorizationUrl);
    const p = u.searchParams;
    const challenge = p.get('code_challenge') ?? '';
    if (p.get('code_challenge_method') !== 'S256' || challenge === '')
      throw new Error('fake idp: the authorization request has no PKCE S256 challenge');
    const state = p.get('state') ?? '';
    if (state === '') throw new Error('fake idp: no state');
    const which: Grant['which'] =
      u.host === 'accounts.google.com' ? 'google' : u.host === 'github.com' ? 'github' : 'oidc';
    const code = `code-${++this.#n}`;
    this.#grants.set(code, {
      person,
      clientId: p.get('client_id') ?? '',
      redirectUri: p.get('redirect_uri') ?? '',
      challenge,
      nonce: p.get('nonce') ?? undefined,
      which,
      forced: p.get('max_age') === '0',
      asked: (p.get('claims') ?? '').includes('"auth_time"'),
    });
    const back = new URL(p.get('redirect_uri') ?? '');
    back.searchParams.set('code', code);
    back.searchParams.set('state', state);
    if (this.switches.callbackIss !== undefined) back.searchParams.set('iss', this.switches.callbackIss);
    return back.href;
  }

  // ---------------------------------------------------------------------------------------------- tokens

  async #idToken(g: Grant, issuer: string): Promise<string> {
    const s = this.switches;
    const now = Math.floor(this.#now() / 1000);
    const claims: Record<string, unknown> = {
      iss: s.iss ?? issuer,
      aud: s.aud ?? g.clientId,
      sub: g.person.sub,
      iat: now - (s.issuedAgo ?? 0),
      exp: now + (s.expiresIn ?? 300),
    };
    if (s.azp !== undefined) claims['azp'] = s.azp;
    const nonce = s.nonce === undefined ? g.nonce : s.nonce;
    if (nonce !== null && nonce !== undefined) claims['nonce'] = nonce;
    if (s.noEmail !== true && s.emailViaUserinfo !== true) {
      claims['email'] = g.person.email;
      claims['email_verified'] = g.person.emailVerified ?? true;
    }
    if (g.person.name !== undefined) claims['name'] = g.person.name;
    if (g.person.hd !== undefined) claims['hd'] = g.person.hd;
    if (g.person.amr !== undefined) claims['amr'] = g.person.amr;
    if (g.person.acr !== undefined) claims['acr'] = g.person.acr;
    if (g.person.authTime !== undefined) claims['auth_time'] = g.person.authTime;
    else if ((g.forced || g.asked || g.which === 'oidc') && s.noAuthTime !== true) claims['auth_time'] = now;
    return this.#sign(claims, s);
  }

  async #sign(claims: Record<string, unknown>, s: Switches, rsa = false): Promise<string> {
    if (s.alg === 'none') {
      return `${b64(JSON.stringify({ alg: 'none', typ: 'JWT' }))}.${b64(JSON.stringify(claims))}.`;
    }
    if (s.alg === 'HS256') {
      // The classic confusion attack: an HMAC token whose secret is public key material.
      const key = new TextEncoder().encode(JSON.stringify((await this.#current()).jwk));
      return new SignJWT(claims)
        .setProtectedHeader({ alg: 'HS256', kid: s.kid ?? (await this.#current()).kid })
        .sign(key);
    }
    const key = rsa
      ? await this.#rsaKey()
      : s.kid !== undefined && !this.#keys.some((k) => k.kid === s.kid)
        ? await this.#unpublished()
        : await this.#current();
    return new SignJWT(claims)
      .setProtectedHeader({ alg: rsa ? 'RS256' : 'ES256', kid: s.kid ?? key.kid })
      .sign(key.privateKey);
  }

  async #rsaKey(): Promise<KeyPair> {
    this.#rsa ??= await this.#newKey('RS256');
    return this.#rsa;
  }

  /** A Cloudflare Access assertion (RS256) for `person`. */
  async accessAssertion(person: FakePerson = this.person): Promise<string> {
    const s = this.switches;
    const now = Math.floor(this.#now() / 1000);
    const claims: Record<string, unknown> = {
      iss: s.iss ?? `https://${this.#team}.cloudflareaccess.com`,
      aud: s.aud ?? [this.#aud],
      sub: person.sub,
      iat: now - (s.issuedAgo ?? 0),
      exp: now + (s.expiresIn ?? 3600),
      type: s.accessType ?? 'app',
    };
    if (s.accessNoEmail !== true) claims['email'] = person.email;
    if (person.amr !== undefined) claims['amr'] = person.amr;
    return this.#sign(claims, s, true);
  }

  // ---------------------------------------------------------------------------------------------- fetch

  readonly fetch: FetchLike = async (url, init) => {
    const u = new URL(url);
    const method = (init.method ?? 'GET').toUpperCase();
    const body =
      typeof init.body === 'string'
        ? init.body
        : init.body instanceof URLSearchParams
          ? init.body.toString()
          : '';
    const headers: Record<string, string> = {};
    new Headers(init.headers).forEach((v, k) => {
      headers[k] = v;
    });
    this.requests.push({ method, url, body, headers });
    if (init.redirect !== 'manual')
      throw new Error('fake idp: a sign-in request did not ask for redirect: manual');
    if (this.switches.delayMs !== undefined) {
      await new Promise((resolve, reject) => {
        const t = setTimeout(resolve, this.switches.delayMs);
        init.signal?.addEventListener('abort', () => {
          clearTimeout(t);
          reject(new DOMException('aborted', 'AbortError'));
        });
      });
    }
    const which = this.#endpoint(u, method);
    if (which === undefined) return new Response('not found', { status: 404 });
    if (this.switches.redirect === which.kind)
      return new Response(null, { status: 302, headers: { location: 'https://elsewhere.example.test/' } });
    if (this.switches.oversized === which.kind)
      return new Response(`{"padding":"${'x'.repeat(1024 * 1024 + 10)}"}`, {
        headers: { 'content-type': 'application/json' },
      });
    return which.answer(u, headers, body);
  };

  #endpoint(
    u: URL,
    method: string,
  ):
    | {
        kind: 'jwks' | 'token' | 'discovery' | 'userinfo' | 'github-user';
        answer: (u: URL, h: Record<string, string>, b: string) => Promise<Response> | Response;
      }
    | undefined {
    const host = u.host;
    const path = u.pathname;
    const jwks = {
      kind: 'jwks' as const,
      answer: async () => {
        await this.#current();
        return json({ keys: this.#keys.map((k) => k.jwk) });
      },
    };
    if (host === new URL(this.#issuer).host) {
      if (path === '/.well-known/openid-configuration')
        return {
          kind: 'discovery',
          answer: () =>
            json({
              issuer: this.#issuer,
              authorization_endpoint: `${this.#issuer}/authorize`,
              token_endpoint: `${this.#issuer}/token`,
              jwks_uri: `${this.#issuer}/jwks`,
              userinfo_endpoint: `${this.#issuer}/userinfo`,
              response_types_supported: ['code'],
              code_challenge_methods_supported: ['S256'],
              id_token_signing_alg_values_supported: ['ES256'],
              token_endpoint_auth_methods_supported: ['client_secret_basic', 'client_secret_post'],
            }),
        };
      if (path === '/jwks') return jwks;
      if (path === '/token' && method === 'POST')
        return { kind: 'token', answer: (_u, h, b) => this.#token('oidc', this.#issuer, h, b) };
      if (path === '/userinfo') return { kind: 'userinfo', answer: (_u, h) => this.#userinfo(h) };
      return undefined;
    }
    if (host === 'accounts.google.com' && path === '/.well-known/openid-configuration')
      return {
        kind: 'discovery',
        answer: () =>
          json({
            issuer: 'https://accounts.google.com',
            authorization_endpoint: 'https://accounts.google.com/o/oauth2/v2/auth',
            token_endpoint: 'https://oauth2.googleapis.com/token',
            jwks_uri: 'https://www.googleapis.com/oauth2/v3/certs',
            userinfo_endpoint: 'https://openidconnect.googleapis.com/v1/userinfo',
            response_types_supported: ['code'],
            code_challenge_methods_supported: ['S256', 'plain'],
            id_token_signing_alg_values_supported: ['ES256'],
            token_endpoint_auth_methods_supported: ['client_secret_post', 'client_secret_basic'],
          }),
      };
    if (host === 'www.googleapis.com' && path === '/oauth2/v3/certs') return jwks;
    if (host === 'oauth2.googleapis.com' && path === '/token' && method === 'POST')
      return {
        kind: 'token',
        answer: (_u, h, b) => this.#token('google', 'https://accounts.google.com', h, b),
      };
    if (host === 'github.com' && path === '/login/oauth/access_token' && method === 'POST')
      return { kind: 'token', answer: (_u, h, b) => this.#githubToken(h, b) };
    if (host === 'api.github.com' && path === '/user')
      return { kind: 'github-user', answer: (_u, h) => this.#githubUser(h) };
    if (host === 'api.github.com' && path === '/user/emails')
      return { kind: 'github-user', answer: (_u, h) => this.#githubEmails(h) };
    if (host === `${this.#team}.cloudflareaccess.com` && path === '/cdn-cgi/access/certs')
      return {
        kind: 'jwks',
        answer: async () => json({ keys: [(await this.#rsaKey()).jwk], public_cert: {}, public_certs: [] }),
      };
    if (host === `${this.#team}.cloudflareaccess.com` && path === '/cdn-cgi/access/get-identity')
      return { kind: 'userinfo', answer: (_u, h) => this.#accessIdentity(h) };
    return undefined;
  }

  /** Access's own endpoint: the identity of the `CF_Authorization` cookie, with the time of the login. */
  #accessIdentity(headers: Record<string, string>): Response {
    const token = /^CF_Authorization=([^;]+)$/.exec(headers['cookie'] ?? '')?.[1];
    if (token === undefined || this.switches.accessIdentity === 'error')
      return json({ err: 'no identity' }, 400);
    if (this.switches.accessIdentity === 'server-error') return json({ err: 'down' }, 503);
    if (this.switches.accessIdentity === 'redirect')
      return new Response(null, { status: 302, headers: { location: 'https://elsewhere.example.com/' } });
    if (this.switches.accessIdentity === 'junk') return new Response('<html>', { status: 200 });
    const claims = JSON.parse(atob((token.split('.')[1] ?? '').replace(/-/g, '+').replace(/_/g, '/')));
    return json({
      email: this.switches.accessIdentity === 'other-email' ? 'eve@example.com' : claims.email,
      ...(this.switches.accessIdentityAmr === undefined ? {} : { amr: this.switches.accessIdentityAmr }),
      ...(this.switches.accessIdentity === 'no-iat'
        ? {}
        : { iat: Math.floor(this.#now() / 1000) - (this.switches.accessLoginAgo ?? 0) }),
    });
  }

  async #token(
    which: Grant['which'],
    issuer: string,
    headers: Record<string, string>,
    body: string,
  ): Promise<Response> {
    const f = new URLSearchParams(body);
    if (this.switches.tokenError !== undefined)
      return json(
        { error: 'invalid_grant', error_description: 'the code was refused' },
        this.switches.tokenError,
      );
    let secret = f.get('client_secret') ?? undefined;
    let id = f.get('client_id') ?? undefined;
    const auth = headers['authorization'];
    if (auth?.startsWith('Basic ')) {
      const [i, s] = atob(auth.slice(6)).split(':');
      id = decodeURIComponent((i ?? '').replace(/\+/g, '%20'));
      secret = decodeURIComponent((s ?? '').replace(/\+/g, '%20'));
    }
    const code = f.get('code') ?? '';
    const g = this.#grants.get(code);
    this.#grants.delete(code); // single use
    if (
      g === undefined ||
      g.which !== which ||
      secret !== FAKE_CLIENT_SECRET ||
      id !== g.clientId ||
      f.get('redirect_uri') !== g.redirectUri ||
      (await pkceS256(f.get('code_verifier') ?? '')) !== g.challenge
    )
      return json({ error: 'invalid_grant' }, 400);
    const access = `at-${++this.#n}`;
    this.#tokens.set(access, g);
    return json({ access_token: access, token_type: 'Bearer', id_token: await this.#idToken(g, issuer) });
  }

  #userinfo(headers: Record<string, string>): Response {
    const g = this.#tokens.get((headers['authorization'] ?? '').replace(/^Bearer /, ''));
    if (g === undefined) return json({ error: 'invalid_token' }, 401);
    return json({
      sub: this.switches.userinfoSub ?? g.person.sub,
      ...(this.switches.noEmail === true
        ? {}
        : { email: g.person.email, email_verified: g.person.emailVerified ?? true }),
    });
  }

  async #githubToken(headers: Record<string, string>, body: string): Promise<Response> {
    const f = new URLSearchParams(body);
    if (this.switches.tokenError !== undefined)
      return json({ error: 'bad_verification_code' }, this.switches.tokenError);
    const code = f.get('code') ?? '';
    const g = this.#grants.get(code);
    this.#grants.delete(code);
    void headers;
    if (
      g === undefined ||
      g.which !== 'github' ||
      f.get('client_secret') !== FAKE_CLIENT_SECRET ||
      f.get('client_id') !== g.clientId ||
      f.get('redirect_uri') !== g.redirectUri ||
      (await pkceS256(f.get('code_verifier') ?? '')) !== g.challenge
    )
      return json({ error: 'bad_verification_code' });
    const access = `gho_${++this.#n}`;
    this.#tokens.set(access, g);
    return json({ access_token: access, token_type: 'bearer', scope: 'read:user,user:email' });
  }

  #githubGrant(headers: Record<string, string>): Grant | undefined {
    return this.#tokens.get((headers['authorization'] ?? '').replace(/^Bearer /, ''));
  }

  #githubUser(headers: Record<string, string>): Response {
    const g = this.#githubGrant(headers);
    if (g === undefined) return json({ message: 'Bad credentials' }, 401);
    return json({
      id: g.person.githubId ?? Number(g.person.sub.replace(/\D/g, '') || 1),
      login: 'ada-harbor',
      name: g.person.name ?? null,
    });
  }

  #githubEmails(headers: Record<string, string>): Response {
    const g = this.#githubGrant(headers);
    if (g === undefined) return json({ message: 'Bad credentials' }, 401);
    const email =
      this.switches.githubPrimaryUppercase === true ? g.person.email.toUpperCase() : g.person.email;
    return json([
      { email: 'other@example.com', primary: false, verified: true },
      ...(this.switches.githubNoPrimary === true
        ? []
        : [
            {
              email,
              primary: true,
              verified: this.switches.githubPrimaryUnverified !== true && g.person.emailVerified !== false,
            },
          ]),
    ]);
  }
}
