// SPDX-License-Identifier: Apache-2.0
// A team server in memory: real SQLite storage, the fake Mirakl instance as the outbound fetch, a movable clock and a
// logger that keeps its lines, so tests can look for anything that must never be logged.

import {
  createLogger,
  DEFAULT_LIMITS,
  type FetchLike,
  type Limits,
  webCryptoRandom,
} from '@mirakl-bridge/core';
import type { Storage, WorkspaceRecord } from '@mirakl-bridge/storage';
import { newId } from '@mirakl-bridge/storage';
import { openSqliteStorage } from '@mirakl-bridge/storage-sqlite';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import type { Hono } from 'hono';
import {
  credentialAad,
  generateMasterKey,
  hashToken,
  loadKeyring,
  newToken,
  seal,
} from '../../auth/src/index.ts';
import {
  FAKE_OPERATOR_KEY,
  FAKE_SELLER_KEY,
  FakeMirakl,
  type FakeOptions,
} from '../../core/test/harness/index.ts';
import { type AppConfig, type AppDeps, createApp, HostedTasks, type HostedTasksDeps } from '../src/index.ts';

export const PUBLIC_URL = 'https://mcp.example.test';
export const FIXED_NOW = 1_800_000_000_000;

export interface Harness {
  readonly app: Hono<never>;
  readonly storage: Storage;
  readonly fake: FakeMirakl;
  readonly deps: AppDeps;
  readonly logs: string[];
  readonly clock: { now(): number; advance(ms: number): void };
  seed(options?: SeedOptions): Promise<Seeded>;
  request(path: string, init?: RequestInit): Promise<Response>;
  mcp(path: string, token: string, body: unknown, headers?: Record<string, string>): Promise<Response>;
  connect(
    seeded: Seeded,
    era: 'legacy' | 'modern',
    headers?: Record<string, string>,
    client?: { capabilities?: object; configure?: (client: Client) => void },
  ): Promise<Client>;
}

export interface SeedOptions {
  readonly slug?: string;
  readonly role?: 'operator' | 'seller';
  readonly mode?: 'stored' | 'pass-through' | 'personal';
  readonly groups?: readonly string[];
  readonly grantGroups?: readonly string[];
  readonly customerData?: boolean;
  readonly grantCustomerData?: boolean;
  readonly accounting?: boolean;
  readonly grantAccounting?: boolean;
  readonly shopIds?: readonly number[];
  readonly email?: string;
  readonly authKind?: 'bearer' | 'api-key' | 'oauth2';
  /**
   * The write switches of the rows (ADR-0024). `true`: workspace, experimental, grant and token all on. An object turns
   * each one on or off (default on); `policy` is the workspace's approval policy.
   */
  readonly writes?:
    | boolean
    | {
        readonly workspace?: boolean;
        readonly experimental?: boolean;
        readonly grant?: boolean;
        readonly token?: boolean;
        readonly policy?: 'panel' | 'client';
      };
}

/** The deployment's write switches on, with the default limits (ADR-0024). */
export const WRITES_ON: NonNullable<AppConfig['writes']> = {
  enabled: true,
  experimental: true,
  limitPerGrant: 20,
  limitPerDeployment: 200,
  priceChangePct: 20,
};

export interface Seeded {
  readonly token: string;
  readonly tokenId: string;
  readonly userId: string;
  readonly workspace: WorkspaceRecord;
  readonly slug: string;
  readonly grantId: string;
}

const ALL = ['core', 'orders', 'offers', 'shops', 'catalog', 'imports', 'diagnostics', 'messages', 'reports'];

export async function harness(
  options: {
    config?: Partial<AppConfig>;
    fake?: FakeOptions;
    limits?: Partial<Limits>;
    clientAddress?: AppDeps['clientAddress'];
    storage?: Storage;
    fetch?: FetchLike;
    identityFetch?: FetchLike;
    clientMetadataFetch?: FetchLike;
    pages?: AppDeps['pages'];
    telemetry?: AppDeps['telemetry'];
    apiBase?: string;
    /** MCP Tasks on (ADR-0030), with test timings. */
    tasks?: Pick<HostedTasksDeps, 'limits' | 'heartbeatMs' | 'leaseMs'>;
    sharedCache?: AppDeps['sharedCache'];
    /** Shared gate policy (concurrency comes from the config). */
    gate?: AppDeps['gate'];
    /** False as on Workers: requests do not queue for a slot in process, only the shared gate holds them. */
    queueAcrossRequests?: boolean;
  } = {},
): Promise<Harness> {
  const storage = options.storage ?? openSqliteStorage(':memory:');
  await storage.migrate();
  const fake = new FakeMirakl(options.fake);
  const logs: string[] = [];
  let now = FIXED_NOW;
  const clock = {
    now: () => now,
    advance: (ms: number) => {
      now += ms;
    },
  };
  const keyring = await loadKeyring({ current: generateMasterKey(1) });
  const config: AppConfig = {
    publicUrl: PUBLIC_URL,
    passThrough: false,
    testMode: false,
    allowedInstanceDomains: [],
    allowPrivateAddresses: false,
    limits: { ...DEFAULT_LIMITS, ...options.limits },
    concurrency: 3,
    maxRequestBytes: 64 * 1024,
    requestTimeoutMs: 10_000,
    rateLimits: {
      perUserPerMinute: 1000,
      perDevicePerMinute: 1000,
      perAdminPerMinute: 100,
      authFailuresPerMinute: 5,
    },
    auditRetentionDays: 90,
    ...options.config,
  };
  const deps: AppDeps = {
    storage,
    keyring,
    config,
    fetch: options.fetch ?? fake.fetch,
    clock,
    random: webCryptoRandom,
    logger: createLogger({ level: 'debug', sink: (line) => void logs.push(line), now: () => now }),
    ...(options.clientAddress === undefined ? {} : { clientAddress: options.clientAddress }),
    ...(options.identityFetch === undefined ? {} : { identityFetch: options.identityFetch }),
    ...(options.clientMetadataFetch === undefined
      ? {}
      : { clientMetadataFetch: options.clientMetadataFetch }),
    ...(options.pages === undefined ? {} : { pages: options.pages }),
    ...(options.telemetry === undefined ? {} : { telemetry: options.telemetry }),
    ...(options.tasks === undefined
      ? {}
      : {
          tasks: new HostedTasks({
            storage,
            keyring,
            clock,
            random: webCryptoRandom,
            logger: createLogger({ level: 'debug', sink: (line) => void logs.push(line), now: () => now }),
            ...options.tasks,
          }),
        }),
    ...(options.sharedCache === undefined ? {} : { sharedCache: options.sharedCache }),
    ...(options.gate === undefined ? {} : { gate: options.gate }),
    ...(options.queueAcrossRequests === undefined
      ? {}
      : { queueAcrossRequests: options.queueAcrossRequests }),
  };
  const app = createApp(deps);
  const instance = await storage.instances.create(
    { name: 'harbor', apiBase: options.apiBase ?? 'https://harbor-lane.mirakl.net/api' },
    now,
  );
  let counter = 0;

  const request = (path: string, init?: RequestInit) =>
    Promise.resolve(app.request(path.startsWith('http') ? path : `${PUBLIC_URL}${path}`, init));

  const h: Harness = {
    app: app as unknown as Hono<never>,
    storage,
    fake,
    deps,
    logs,
    clock,
    request,
    async seed(o = {}) {
      counter++;
      const role = o.role ?? 'operator';
      const slug = o.slug ?? 'harbor-lane';
      const mode = o.mode ?? 'stored';
      const authKind = o.authKind ?? (role === 'operator' ? 'bearer' : 'api-key');
      let credentialId: string | undefined;
      if (mode === 'stored') {
        credentialId = newId('crd');
        await storage.credentials.create(
          {
            id: credentialId,
            instanceId: instance.id,
            name: `key${counter}`,
            role,
            authKind,
            sealed: await seal(
              keyring,
              role === 'operator' ? FAKE_OPERATOR_KEY : FAKE_SELLER_KEY,
              credentialAad({ id: credentialId, instanceId: instance.id, role }),
            ),
            hint: '…',
            ...(role === 'seller' ? { shopId: 2001 } : {}),
            ...(authKind === 'oauth2' ? { clientId: 'client-harbor' } : {}),
          },
          now,
        );
      }
      const w = o.writes === undefined || o.writes === false ? undefined : o.writes === true ? {} : o.writes;
      const workspace = await storage.workspaces.create(
        {
          ...(w === undefined
            ? {}
            : {
                writes: w.workspace !== false,
                writesExperimental: w.experimental !== false,
                approvalPolicy: (w as { policy?: 'panel' | 'client' }).policy ?? 'panel',
              }),
          slug,
          name: slug,
          mode,
          instanceId: instance.id,
          ...(credentialId === undefined ? {} : { credentialId }),
          role,
          groups: o.groups ?? ALL,
          customerData: o.customerData ?? false,
          accounting: o.accounting ?? false,
        },
        now,
      );
      const user = await storage.users.create(
        { name: `User ${counter}`, email: o.email ?? `user${counter}@example.test`, role: 'member' },
        now,
      );
      const grant = await storage.grants.create(
        {
          workspaceId: workspace.id,
          userId: user.id,
          groups: o.grantGroups ?? o.groups ?? ALL,
          customerData: o.grantCustomerData ?? o.customerData ?? false,
          accounting: o.grantAccounting ?? o.accounting ?? false,
          ...(w === undefined ? {} : { writes: w.grant !== false }),
          ...(o.shopIds === undefined ? {} : { shopIds: o.shopIds }),
        },
        now,
      );
      const token = newToken('device');
      const record = await storage.tokens.create(
        {
          kind: 'device',
          userId: user.id,
          workspaceId: workspace.id,
          name: 'laptop',
          hash: await hashToken(token),
          expiresAt: now + 90 * 86_400_000,
          ...(w === undefined ? {} : { writes: w.token !== false }),
        },
        now,
      );
      return { token, tokenId: record.id, userId: user.id, workspace, slug, grantId: grant.id };
    },
    mcp(path, token, body, headers = {}) {
      return request(path, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          ...headers,
        },
        body: JSON.stringify(body),
      });
    },
    async connect(seeded, era, headers = {}, extra = {}) {
      const transport = new StreamableHTTPClientTransport(new URL(`${PUBLIC_URL}/w/${seeded.slug}/mcp`), {
        fetch: (input, init) =>
          Promise.resolve(app.request(input instanceof Request ? input : String(input), init)),
        requestInit: { headers: { authorization: `Bearer ${seeded.token}`, ...headers } },
      });
      const client = new Client({ name: 'test', version: '0.0.0' }, {
        ...(extra.capabilities === undefined ? {} : { capabilities: extra.capabilities }),
        ...(era === 'modern' ? { versionNegotiation: { mode: 'auto' as const } } : {}),
      } as ConstructorParameters<typeof Client>[1]);
      extra.configure?.(client);
      await client.connect(transport);
      return client;
    },
  };
  return h;
}

/** A JSON-RPC tools/call body for the legacy era (stateless: no initialize needed per request). */
export const rpc = (
  method: string,
  params: unknown = {},
  id = 1,
): { jsonrpc: string; id: number; method: string; params: unknown } => ({
  jsonrpc: '2.0',
  id: id,
  method: method,
  params: params,
});

/** The text of a tool result. */
export const textOf = (r: unknown): string =>
  ((r as { content?: Array<{ text?: string }> }).content ?? []).map((c) => c.text ?? '').join('\n');

/**
 * `text` with its random request ids (16 hex characters) and UUIDs blanked. A key hint (its last four characters) can
 * be hex, so it may occur by chance inside one of them: look for hints in this, and for whole keys in the original.
 */
export function withoutRandomIds(text: string): string {
  return text
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/g, '<uuid>')
    .replace(/\b[0-9a-f]{16}\b/g, '<request-id>');
}
