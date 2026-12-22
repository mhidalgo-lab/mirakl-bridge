// SPDX-License-Identifier: Apache-2.0
// The panel under test: the app with every identity provider enabled against the fake provider, and a `Browser` with
// a cookie jar that never follows redirects by itself (so each step can be asserted).
import { type IdentityConfig, parseIdentityConfig } from '@mirakl-bridge/auth';
import type { UserRole } from '@mirakl-bridge/storage';
import {
  FAKE_AUD,
  FAKE_CLIENT_ID,
  FAKE_CLIENT_SECRET,
  FAKE_ISSUER,
  FAKE_TEAM,
  FakeIdp,
  type FakePerson,
} from '../../auth/test/harness/fake-idp.ts';
import type { AppConfig } from '../src/deps.ts';
import { FIXED_NOW, type Harness, harness, PUBLIC_URL } from './helpers.ts';

export { FAKE_CLIENT_SECRET, FakeIdp, type FakePerson, PUBLIC_URL };

export const ALL_PROVIDERS: Record<string, string> = {
  MB_GOOGLE_CLIENT_ID: FAKE_CLIENT_ID,
  MB_GOOGLE_CLIENT_SECRET: FAKE_CLIENT_SECRET,
  MB_GITHUB_CLIENT_ID: FAKE_CLIENT_ID,
  MB_GITHUB_CLIENT_SECRET: FAKE_CLIENT_SECRET,
  MB_OIDC_ISSUER: FAKE_ISSUER,
  MB_OIDC_CLIENT_ID: FAKE_CLIENT_ID,
  MB_OIDC_CLIENT_SECRET: FAKE_CLIENT_SECRET,
  MB_OIDC_LABEL: 'Harbor Lane SSO',
  MB_CF_ACCESS_TEAM: FAKE_TEAM,
  MB_CF_ACCESS_AUD: FAKE_AUD,
};

export const ADA: FakePerson = { sub: 'sub-ada', email: 'ada@example.com', name: 'Ada Harbor' };
export const BEN: FakePerson = { sub: 'sub-ben', email: 'ben@example.com', name: 'Ben Quay' };

export interface Panel extends Harness {
  readonly idp: FakeIdp;
  readonly identity: IdentityConfig;
  /** Every response text and header (but `set-cookie`) any browser saw, to scan for secrets. */
  readonly seen: string[];
  browser(): Browser;
  user(email: string, role?: UserRole, name?: string): ReturnType<Harness['storage']['users']['create']>;
  /** Everything stored, plus the log, as one string for secret scans. */
  everything(): Promise<string>;
}

export async function panel(
  options: {
    env?: Record<string, string>;
    config?: Partial<AppConfig>;
    pages?: Parameters<typeof harness>[0] extends infer O
      ? O extends { pages?: infer P }
        ? P
        : never
      : never;
    clientAddress?: Parameters<typeof harness>[0] extends infer O
      ? O extends { clientAddress?: infer P }
        ? P
        : never
      : never;
    /** The fake instance's options (hostile upstream text, errors). */
    fake?: NonNullable<Parameters<typeof harness>[0]>['fake'];
    /** The fetch that reaches Client ID Metadata Documents. */
    clientMetadataFetch?: NonNullable<Parameters<typeof harness>[0]>['clientMetadataFetch'];
    /** A storage to use instead of a fresh in-memory one (to count queries). */
    storage?: NonNullable<Parameters<typeof harness>[0]>['storage'];
    /** Other harness options (the upstream fetch, tasks). */
    harness?: Pick<NonNullable<Parameters<typeof harness>[0]>, 'fetch' | 'tasks'>;
  } = {},
): Promise<Panel> {
  let h!: Harness;
  const idp = new FakeIdp({ now: () => h.clock.now() });
  const identity = parseIdentityConfig(options.env ?? ALL_PROVIDERS, { testMode: true });
  h = await harness({
    config: { testMode: true, identity, ...options.config },
    identityFetch: idp.fetch,
    ...options.harness,
    ...(options.pages === undefined ? {} : { pages: options.pages }),
    ...(options.clientAddress === undefined ? {} : { clientAddress: options.clientAddress }),
    ...(options.fake === undefined ? {} : { fake: options.fake }),
    ...(options.clientMetadataFetch === undefined
      ? {}
      : { clientMetadataFetch: options.clientMetadataFetch }),
    ...(options.storage === undefined ? {} : { storage: options.storage }),
  });
  const seen: string[] = [];
  const p: Panel = Object.assign(h, {
    idp,
    identity,
    seen,
    browser: () => new Browser(p),
    user: (email: string, role: UserRole = 'member', name = 'Someone') =>
      h.storage.users.create({ name, email, role }, h.clock.now()),
    async everything() {
      const out: unknown[] = [];
      for (const repo of ['users', 'identities', 'audit', 'tokens', 'workspaces', 'credentials'] as const) {
        if (repo === 'identities') {
          for (const u of (await h.storage.users.list({ limit: 100 })).items)
            out.push(await h.storage.identities.list(u.id));
          continue;
        }
        let after: string | undefined;
        do {
          const page = await (
            h.storage[repo] as unknown as {
              list(q: object): Promise<{ items: readonly unknown[]; next?: string | undefined }>;
            }
          ).list({ limit: 100, ...(after === undefined ? {} : { after }) });
          out.push(...page.items);
          after = page.next;
        } while (after !== undefined);
      }
      return [JSON.stringify(out), ...h.logs, ...seen].join('\n');
    },
  });
  return p;
}

export interface Step {
  readonly res: Response;
  readonly status: number;
  readonly location: string | null;
  readonly text: string;
  readonly cookies: ReadonlyMap<string, string>;
}

/** A browser: a cookie jar, same-origin POSTs, no automatic redirects. */
export class Browser {
  readonly jar = new Map<string, string>();
  constructor(readonly p: Panel) {}

  cookieHeader(): string {
    return [...this.jar].map(([k, v]) => `${k}=${v}`).join('; ');
  }

  async fetch(path: string, init: RequestInit & { form?: Record<string, string> } = {}): Promise<Step> {
    const headers = new Headers(init.headers);
    if (this.jar.size > 0 && !headers.has('cookie')) headers.set('cookie', this.cookieHeader());
    let body = init.body;
    if (init.form !== undefined) {
      body = new URLSearchParams(init.form).toString();
      headers.set('content-type', 'application/x-www-form-urlencoded');
    }
    const method = init.method ?? 'GET';
    if (method !== 'GET' && !headers.has('origin')) headers.set('origin', PUBLIC_URL);
    const { form: _form, ...rest } = init;
    const res = await this.p.request(path, {
      ...rest,
      method,
      headers,
      ...(body === undefined ? {} : { body }),
    });
    const cookies = new Map<string, string>();
    for (const line of res.headers.getSetCookie()) {
      const [pair = '', ...attrs] = line.split(';');
      const eq = pair.indexOf('=');
      const name = pair.slice(0, eq).trim();
      const value = pair.slice(eq + 1).trim();
      cookies.set(name, line);
      if (value === '' || attrs.some((a) => a.trim().toLowerCase() === 'max-age=0')) this.jar.delete(name);
      else this.jar.set(name, value);
    }
    const text = await res.text();
    this.p.seen.push(
      text,
      [...res.headers]
        .filter(([k]) => k !== 'set-cookie')
        .map(([k, v]) => `${k}: ${v}`)
        .join('\n'),
    );
    return { res, status: res.status, location: res.headers.get('location'), text, cookies };
  }

  /** Start at the provider, authorize as `person`, and come back: returns the callback response. */
  async signIn(
    provider: 'google' | 'github' | 'oidc',
    person: FakePerson = ADA,
    o: { returnTo?: string; reauth?: boolean } = {},
  ): Promise<Step> {
    const start = await this.start(provider, o);
    return this.callback(provider, start, person);
  }

  start(provider: string, o: { returnTo?: string; reauth?: boolean } = {}): Promise<Step> {
    const q = new URLSearchParams();
    if (o.reauth === true) q.set('reauth', '1');
    if (o.returnTo !== undefined) q.set('return', o.returnTo);
    const s = q.toString();
    return this.fetch(`/auth/start/${provider}${s === '' ? '' : `?${s}`}`);
  }

  /** The provider's side, then the callback request. */
  async callback(provider: string, start: Step, person: FakePerson = ADA, extra = ''): Promise<Step> {
    if (start.status !== 302 || start.location === null) throw new Error(`start answered ${start.status}`);
    const back = new URL(await this.p.idp.authorize(start.location, person));
    return this.fetch(`/auth/callback/${provider}${back.search}${extra}`);
  }

  /** The session cookie, or undefined. */
  get session(): string | undefined {
    return this.jar.get('__Host-mb_session');
  }
}

export { FIXED_NOW };
