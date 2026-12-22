// SPDX-License-Identifier: Apache-2.0
// The OAuth authorization server under test (ADR-0023): the panel harness with OAuth on, a fake client-metadata server
// and the steps a client and a person take (authorize, consent, token).
import type { FetchLike } from '@mirakl-bridge/core';
import type { AppConfig } from '../src/deps.ts';
import type { Seeded, SeedOptions } from './helpers.ts';
import { ADA, type Browser, type Panel, PUBLIC_URL, panel } from './panel-harness.ts';

export { ADA, PUBLIC_URL };

export const CLIENT_ID = 'https://client.example.test/meta.json';
export const REDIRECT = 'https://app.example.test/cb';
export const IP = '203.0.113.9';

const enc = new TextEncoder();
const b64 = (bytes: Uint8Array): string =>
  btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');

export async function pkce(): Promise<{ verifier: string; challenge: string }> {
  const verifier = b64(crypto.getRandomValues(new Uint8Array(32)));
  const challenge = b64(new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(verifier))));
  return { verifier, challenge };
}

/** A fake client-metadata server: documents by URL; every fetch is counted. */
export class FakeClients {
  readonly docs = new Map<string, { status?: number; type?: string; body: string; cache?: string }>();
  readonly fetched: string[] = [];
  fetch: FetchLike = (url) => {
    this.fetched.push(String(url));
    const d = this.docs.get(String(url));
    if (d === undefined) return Promise.resolve(new Response('nope', { status: 404 }));
    return Promise.resolve(
      new Response(d.body, {
        status: d.status ?? 200,
        headers: {
          'content-type': d.type ?? 'application/json',
          ...(d.cache === undefined ? {} : { 'cache-control': d.cache }),
        },
      }),
    );
  };
  set(clientId: string, doc: Record<string, unknown>, extra: { cache?: string } = {}): void {
    this.docs.set(clientId, { body: JSON.stringify(doc), ...extra });
  }
}

export interface Scene {
  readonly p: Panel;
  readonly clients: FakeClients;
  readonly seeded: Seeded;
  /** Signed in as Ada, who holds a grant on the workspace. */
  readonly ada: Browser;
}

export const defaultDoc = (clientId = CLIENT_ID, extra: Record<string, unknown> = {}) => ({
  client_id: clientId,
  client_name: 'Harbor Notes',
  redirect_uris: [REDIRECT],
  token_endpoint_auth_method: 'none',
  grant_types: ['authorization_code', 'refresh_token'],
  response_types: ['code'],
  ...extra,
});

export async function scene(
  o: {
    config?: Partial<AppConfig>;
    env?: Record<string, string>;
    signedIn?: boolean;
    clientAddress?: (request: Request) => string | undefined;
    /** The write switches of the seeded rows (see `SeedOptions.writes`). */
    writes?: SeedOptions['writes'];
    /** More harness options (the upstream fetch, tasks). */
    harness?: Parameters<typeof panel>[0] extends infer P
      ? P extends { harness?: infer H }
        ? H
        : never
      : never;
  } = {},
): Promise<Scene> {
  const clients = new FakeClients();
  clients.set(CLIENT_ID, defaultDoc());
  const p = await panel({
    config: { testMode: true, oauth: { enabled: true, clientHosts: [] }, ...o.config },
    clientMetadataFetch: clients.fetch,
    clientAddress: o.clientAddress ?? ((req: Request) => req.headers.get('x-test-ip') ?? IP),
    ...(o.env === undefined ? {} : { env: o.env }),
    ...(o.harness === undefined ? {} : { harness: o.harness }),
  });
  const seeded = await p.seed({
    slug: 'harbor-lane',
    email: ADA.email,
    ...(o.writes === undefined ? {} : { writes: o.writes }),
  });
  const ada = p.browser();
  if (o.signedIn !== false) await ada.signIn('oidc', ADA);
  return { p, clients, seeded, ada };
}

export interface AuthorizeOptions {
  clientId?: string;
  redirectUri?: string;
  state?: string | null;
  challenge?: string | null;
  method?: string | null;
  resource?: string | null;
  responseType?: string | null;
  extra?: Record<string, string>;
  /** The scope parameter to send. */
  scope?: string;
}

export function authorizePath(challenge: string, o: AuthorizeOptions = {}): string {
  const q = new URLSearchParams();
  const set = (k: string, v: string | null | undefined, dflt?: string) => {
    const value = v === undefined ? dflt : v;
    if (value !== undefined && value !== null) q.set(k, value);
  };
  set('response_type', o.responseType, 'code');
  set('client_id', o.clientId, CLIENT_ID);
  set('redirect_uri', o.redirectUri, REDIRECT);
  set('state', o.state, 'st-123');
  set('code_challenge', o.challenge === undefined ? challenge : o.challenge);
  set('code_challenge_method', o.method, 'S256');
  set('resource', o.resource, `${PUBLIC_URL}/w/harbor-lane/mcp`);
  set('scope', o.scope);
  for (const [k, v] of Object.entries(o.extra ?? {})) q.set(k, v);
  return `/oauth/authorize?${q.toString()}`;
}

export const field = (html: string, name: string): string =>
  (new RegExp(`name="${name}" value="([^"]*)"`).exec(html)?.[1] ?? '').replace(/&amp;/g, '&');

/** The query of a redirect to a client. */
export const params = (location: string | null): URLSearchParams =>
  new URL(location ?? 'x://none').searchParams;

export interface Granted {
  readonly code: string;
  readonly verifier: string;
  readonly location: string;
}

/** Authorize, approve on the consent page, and return the code from the redirect. */
export async function grant(
  b: Browser,
  o: AuthorizeOptions & { decision?: 'approve' | 'deny'; allowWrites?: boolean } = {},
): Promise<Granted> {
  const { verifier, challenge } = await pkce();
  const page = await b.fetch(authorizePath(challenge, o));
  if (page.status !== 200) throw new Error(`consent page answered ${page.status}: ${page.location ?? ''}`);
  const post = await b.fetch('/oauth/authorize', {
    method: 'POST',
    form: {
      _csrf: field(page.text, '_csrf'),
      request: field(page.text, 'request'),
      decision: o.decision ?? 'approve',
      ...(o.allowWrites === true ? { allow_writes: '1' } : {}),
    },
  });
  if (post.status !== 303 || post.location === null) throw new Error(`consent answered ${post.status}`);
  return { code: params(post.location).get('code') ?? '', verifier, location: post.location };
}

export const form = (fields: Record<string, string>, headers: Record<string, string> = {}): RequestInit => ({
  method: 'POST',
  headers: { 'content-type': 'application/x-www-form-urlencoded', ...headers },
  body: new URLSearchParams(fields).toString(),
});

export async function token(
  p: Panel,
  fields: Record<string, string>,
  headers: Record<string, string> = {},
): Promise<{ status: number; json: Record<string, unknown>; res: Response }> {
  const res = await p.request('/oauth/token', form(fields, headers));
  const text = await res.text();
  let json: Record<string, unknown> = {};
  try {
    json = JSON.parse(text) as Record<string, unknown>;
  } catch {
    // not JSON: leave empty
  }
  return { status: res.status, json, res };
}

export const exchange = (
  p: Panel,
  g: Granted,
  extra: Record<string, string> = {},
  headers: Record<string, string> = {},
) =>
  token(
    p,
    {
      grant_type: 'authorization_code',
      client_id: CLIENT_ID,
      code: g.code,
      redirect_uri: REDIRECT,
      code_verifier: g.verifier,
      ...extra,
    },
    headers,
  );

export const refresh = (p: Panel, refreshToken: string, extra: Record<string, string> = {}) =>
  token(p, { grant_type: 'refresh_token', client_id: CLIENT_ID, refresh_token: refreshToken, ...extra });

export { PUBLIC_URL as ORIGIN };
