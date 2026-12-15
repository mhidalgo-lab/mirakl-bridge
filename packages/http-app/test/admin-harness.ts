// SPDX-License-Identifier: Apache-2.0
// Shared setup of the admin API tests: an in-memory database, the fake marketplace as the outbound fetch, a captured
// log, and a bootstrapped owner with an admin token.
import { generateMasterKey, loadKeyring } from '@mirakl-bridge/auth';
import {
  createLogger,
  DEFAULT_LIMITS,
  type FetchLike,
  type SharedServices,
  webCryptoRandom,
} from '@mirakl-bridge/core';
import type { Storage, UserRecord } from '@mirakl-bridge/storage';
import { openSqliteStorage } from '@mirakl-bridge/storage-sqlite';
import type { Hono } from 'hono';
import { FakeMirakl } from '../../core/test/harness/index.ts';
import { adminApi, bootstrapOwner } from '../src/admin/index.ts';
import type { AppConfig, AppDeps } from '../src/deps.ts';
import { createSharedServices } from '../src/services.ts';

export const T0 = Date.UTC(2026, 11, 14, 12, 0, 0);

export interface Reply {
  readonly status: number;
  // biome-ignore lint/suspicious/noExplicitAny: test helper over arbitrary JSON
  readonly json: any;
  readonly text: string;
  readonly headers: Headers;
}

export interface Harness {
  storage: Storage;
  deps: AppDeps;
  services: SharedServices;
  app: Hono;
  fake: { current: FakeMirakl };
  logs: string[];
  clock: { t: number };
  owner: UserRecord;
  ownerToken: string;
  /** Every response text seen by `call`, to scan for secrets. */
  seen: string[];
  call(
    token: string | undefined,
    method: string,
    path: string,
    body?: unknown,
    init?: RequestInit,
  ): Promise<Reply>;
  /** Everything stored, as one string (audit rows, records), for secret scans. */
  dump(): Promise<string>;
}

export interface SetupOptions {
  config?: Partial<AppConfig>;
  storage?: (inner: Storage) => Storage;
  deps?: Partial<AppDeps>;
}

export async function setup(options: SetupOptions = {}): Promise<Harness> {
  const inner = openSqliteStorage(':memory:');
  await inner.migrate();
  const keyring = await loadKeyring({ current: generateMasterKey(1) });
  const fake = { current: new FakeMirakl() };
  const logs: string[] = [];
  const clock = { t: T0 };
  const config: AppConfig = {
    publicUrl: 'https://team.example.test',
    passThrough: false,
    testMode: false,
    allowedInstanceDomains: [],
    allowPrivateAddresses: false,
    limits: DEFAULT_LIMITS,
    concurrency: 4,
    maxRequestBytes: 16 * 1024,
    requestTimeoutMs: 10_000,
    rateLimits: {
      perUserPerMinute: 600,
      perDevicePerMinute: 600,
      perAdminPerMinute: 600,
      authFailuresPerMinute: 60,
    },
    auditRetentionDays: 90,
    ...options.config,
  };
  const fetchLike: FetchLike = (url, init) => fake.current.fetch(url, init);
  const storage = options.storage ? options.storage(inner) : inner;
  const deps: AppDeps = {
    storage,
    keyring,
    config,
    fetch: fetchLike,
    clock: { now: () => clock.t },
    random: webCryptoRandom,
    logger: createLogger({ level: 'debug', sink: (line) => logs.push(line) }),
    ...options.deps,
  };
  const services = createSharedServices(deps);
  const app = adminApi(deps, services);
  const boot = await bootstrapOwner(inner, { name: 'Ada Owner', email: 'Ada@Harbor-Lane.example' }, T0);
  const seen: string[] = [];
  const h: Harness = {
    storage: inner,
    deps,
    services,
    app,
    fake,
    logs,
    clock,
    owner: boot.user,
    ownerToken: boot.token,
    seen,
    async call(token, method, path, body, init = {}) {
      const headers = new Headers(init.headers);
      if (token !== undefined) headers.set('authorization', `Bearer ${token}`);
      let payload: string | undefined;
      if (body !== undefined) {
        payload = typeof body === 'string' ? body : JSON.stringify(body);
        if (!headers.has('content-type')) headers.set('content-type', 'application/json');
      }
      const res = await app.request(path, {
        ...init,
        method,
        headers,
        ...(payload === undefined ? {} : { body: payload }),
      });
      const text = await res.text();
      seen.push(text, [...res.headers].map(([k, v]) => `${k}: ${v}`).join('\n'));
      let json: unknown;
      try {
        json = text.length > 0 ? JSON.parse(text) : undefined;
      } catch {
        json = undefined;
      }
      return { status: res.status, json, text, headers: res.headers };
    },
    async dump() {
      const out: unknown[] = [];
      for (const repo of [
        'users',
        'instances',
        'credentials',
        'workspaces',
        'grants',
        'tokens',
        'audit',
      ] as const) {
        let after: string | undefined;
        do {
          const page = await (
            inner[repo] as unknown as {
              list(p: object): Promise<{ items: readonly unknown[]; next?: string | undefined }>;
            }
          ).list({
            limit: 100,
            ...(after === undefined ? {} : { after }),
          });
          out.push(...page.items);
          after = page.next;
        } while (after !== undefined);
      }
      return JSON.stringify(out);
    },
  };
  return h;
}

/** Creates a user through the API as the owner and returns its record. */
export async function mkUser(
  h: Harness,
  name: string,
  role: 'member' | 'admin' | 'owner' = 'member',
): Promise<UserRecord> {
  const r = await h.call(h.ownerToken, 'POST', '/users', {
    name,
    email: `${name.toLowerCase()}@harbor-lane.example`,
    role,
  });
  if (r.status !== 201) throw new Error(`mkUser ${r.status} ${r.text}`);
  return r.json;
}

/** An admin token for a (new) admin user. */
export async function mkAdmin(h: Harness, name = 'Ben'): Promise<{ user: UserRecord; token: string }> {
  const user = await mkUser(h, name, 'admin');
  const r = await h.call(h.ownerToken, 'POST', '/tokens', { kind: 'admin', userId: user.id, name: 'cli' });
  if (r.status !== 201) throw new Error(`mkAdmin ${r.status} ${r.text}`);
  return { user, token: r.json.token };
}

export const INSTANCE = { name: 'harbor', apiBase: 'https://harbor-lane.mirakl.net' };
