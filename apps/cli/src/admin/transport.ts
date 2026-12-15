// SPDX-License-Identifier: Apache-2.0
// The two targets of `admin`. Both speak the admin API's JSON, so commands are written once.
//
// LOCAL (the operator of the host is trusted; needs MB_DATABASE and the master key): the command runs the real admin
// Hono app in process (`adminApi(deps, services).request(...)`), authenticated with a short-lived admin token that
// this module mints for the first enabled owner and revokes when the command ends. Every request therefore goes through
// the same frame as a remote one: token check, rate limit, schema validation, owner-only rules, audit-first writes
// (the audit row is the first statement of the mutation batch), the credential probe (P2-13) and the instance URL
// policy (P2-15, from the same MB_* settings `serve` reads). Nothing is re-implemented here.
//
// REMOTE (MB_ADMIN_URL + MB_ADMIN_TOKEN): the same requests over HTTPS with `outboundFetch` (no redirects).
import { hashToken, newToken } from '@mirakl-bridge/auth';
import { outboundFetch } from '@mirakl-bridge/core';
import { adminApi, createSharedServices } from '@mirakl-bridge/http-app';
import { ConfigError, type Env, present } from '../config.ts';
import { adminLogger, openRuntime, type Runtime } from '../serve/boot.ts';
import { isStrictLoopbackHost, parseServeEnv } from '../serve/env.ts';
import { UsageError } from './args.ts';

export interface ApiReply {
  readonly status: number;
  // biome-ignore lint/suspicious/noExplicitAny: the admin API's JSON, shaped by the caller
  readonly json: any;
}

export interface Transport {
  readonly kind: 'local' | 'remote';
  request(method: string, path: string, body?: unknown): Promise<ApiReply>;
  close(): Promise<void>;
}

/** An error answer of the admin API (or of the network), in words that are safe to print. */
export class ApiFailure extends Error {
  readonly status: number;
  readonly code: string;
  readonly hint: string | undefined;
  constructor(status: number, code: string, message: string, hint?: string) {
    super(message);
    this.name = 'ApiFailure';
    this.status = status;
    this.code = code;
    this.hint = hint;
  }
}

const LOCAL_TOKEN_NAME = 'local-cli';
const LOCAL_TOKEN_TTL_MS = 10 * 60 * 1000;

/** First owner that can sign in, in the database. */
async function firstOwner(runtime: Runtime) {
  let after: string | undefined;
  do {
    const page = await runtime.storage.users.list({ limit: 100, ...(after === undefined ? {} : { after }) });
    const owner = page.items.find((u) => u.role === 'owner' && u.disabledAt === undefined);
    if (owner !== undefined) return owner;
    after = page.next;
  } while (after !== undefined);
  return undefined;
}

export async function openLocal(runtime: Runtime): Promise<Transport> {
  const { deps, storage } = runtime;
  const owner = await firstOwner(runtime);
  if (owner === undefined)
    throw new ConfigError('This database has no owner yet. Run `mirakl-bridge admin init` first.');
  const now = deps.clock.now();
  const text = newToken('admin', deps.random);
  const record = await storage.tokens.create(
    {
      kind: 'admin',
      userId: owner.id,
      name: LOCAL_TOKEN_NAME,
      hash: await hashToken(text),
      expiresAt: now + LOCAL_TOKEN_TTL_MS,
    },
    now,
    { audit: { at: now, kind: 'admin', action: 'cli.local-session', outcome: 'ok', userId: owner.id } },
  );
  const app = adminApi(deps, createSharedServices(deps));
  return {
    kind: 'local',
    async request(method, path, body) {
      const headers: Record<string, string> = { authorization: `Bearer ${text}` };
      let payload: string | undefined;
      if (body !== undefined) {
        payload = JSON.stringify(body);
        headers['content-type'] = 'application/json';
      }
      const res = await app.request(path, {
        method,
        headers,
        ...(payload === undefined ? {} : { body: payload }),
      });
      const raw = await res.text();
      return { status: res.status, json: raw === '' ? undefined : JSON.parse(raw) };
    },
    async close() {
      await storage.tokens.revoke(record.id, deps.clock.now()).catch(() => undefined);
      await runtime.close();
    },
  };
}

export interface RemoteSettings {
  readonly origin: string;
  readonly token: string;
}

export function remoteSettings(env: Env): RemoteSettings {
  const url = env['MB_ADMIN_URL'];
  const token = env['MB_ADMIN_TOKEN'];
  if (!present(url) || !present(token))
    throw new ConfigError(
      'The remote target needs MB_ADMIN_URL (the address of the server, for example https://mirakl-bridge.example.com) and MB_ADMIN_TOKEN (an admin token).',
    );
  return { origin: remoteOrigin(url), token: token.trim() };
}

/** The validated origin of MB_ADMIN_URL (https; http only for loopback). */
export function remoteOrigin(url: string): string {
  let parsed: URL;
  try {
    parsed = new URL(url.trim());
  } catch {
    throw new ConfigError('MB_ADMIN_URL must be an absolute URL.');
  }
  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && isStrictLoopbackHost(parsed.hostname)))
    throw new ConfigError(
      'MB_ADMIN_URL must use https (http is accepted only for localhost, 127.0.0.0/8 and ::1).',
    );
  if (parsed.username !== '' || parsed.password !== '' || parsed.search !== '' || parsed.hash !== '')
    throw new ConfigError('MB_ADMIN_URL must not contain credentials, a query or a fragment.');
  return parsed.origin;
}

export function openRemote(
  settings: RemoteSettings,
  fetchLike: typeof outboundFetch = outboundFetch,
): Transport {
  return {
    kind: 'remote',
    async request(method, path, body) {
      const headers: Record<string, string> = {
        authorization: `Bearer ${settings.token}`,
        accept: 'application/json',
      };
      if (body !== undefined) headers['content-type'] = 'application/json';
      let res: Response;
      try {
        res = await fetchLike(`${settings.origin}/admin/api/v1${path}`, {
          method,
          headers,
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
          signal: AbortSignal.timeout(60_000),
        });
      } catch {
        throw new ApiFailure(0, 'MB_UNREACHABLE', 'The server could not be reached (MB_ADMIN_URL).');
      }
      if (res.status >= 300 && res.status < 400)
        throw new ApiFailure(
          res.status,
          'MB_REDIRECT',
          'The server answered with a redirect, which is not followed.',
          'Check MB_ADMIN_URL: use the exact address (https) of the server.',
        );
      const raw = await res.text();
      let json: unknown;
      try {
        json = raw === '' ? undefined : JSON.parse(raw);
      } catch {
        throw new ApiFailure(
          res.status,
          'MB_BAD_ANSWER',
          'The server did not answer with JSON. Is MB_ADMIN_URL a mirakl-bridge server?',
        );
      }
      return { status: res.status, json };
    },
    async close() {},
  };
}

/** Which target a command uses; `--remote`/`--local` win, then whether the remote variables are set. */
export function chooseTarget(flags: { remote?: boolean; local?: boolean }, env: Env): 'local' | 'remote' {
  if (flags.remote === true && flags.local === true)
    throw new UsageError('Use --remote or --local, not both.');
  if (flags.remote === true) return 'remote';
  if (flags.local === true) return 'local';
  const hasUrl = present(env['MB_ADMIN_URL']);
  const hasToken = present(env['MB_ADMIN_TOKEN']);
  if (hasUrl !== hasToken)
    throw new ConfigError(
      'Set both MB_ADMIN_URL and MB_ADMIN_TOKEN to manage a remote server, or neither to open the local database (MB_DATABASE). Use --local to ignore the remote variables.',
    );
  return hasUrl ? 'remote' : 'local';
}

export async function openTransport(target: 'local' | 'remote', env: Env): Promise<Transport> {
  if (target === 'remote') return openRemote(remoteSettings(env));
  const config = parseServeEnv(env, { mode: 'admin' });
  if (config.masterKey === undefined)
    throw new ConfigError('MB_MASTER_KEY is not set. Local commands need the master key of the database.');
  const runtime = await openRuntime(config, { verify: false, logger: adminLogger(config, env) });
  try {
    return await openLocal(runtime);
  } catch (error) {
    await runtime.close().catch(() => undefined);
    throw error;
  }
}
