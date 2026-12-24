// SPDX-License-Identifier: Apache-2.0
import {
  type Connection,
  ConnectionSet,
  createBudget,
  DEFAULT_LIMITS,
  type FetchLike,
  LimiterPool,
  type Limits,
  makeConnection,
  Secret,
  silentLogger,
  systemClock,
  type ToolContext,
  TtlCache,
  webCryptoRandom,
} from '../../src/index.ts';
import {
  FAKE_API_BASE,
  FAKE_CLIENT_ID,
  FAKE_CLIENT_SECRET,
  FAKE_OPERATOR_KEY,
  FAKE_SELLER_KEY,
  FAKE_TOKEN_URL,
} from './marketplace.ts';

export * from './fake-mirakl.ts';
export * from './marketplace.ts';
export * from './worst-case.ts';

export const operatorConnection = (name = 'default'): Connection =>
  makeConnection({
    name,
    apiBase: FAKE_API_BASE,
    role: 'operator',
    auth: { kind: 'bearer', secret: new Secret(FAKE_OPERATOR_KEY) },
  });

export const sellerConnection = (name = 'seller'): Connection =>
  makeConnection({
    name,
    apiBase: FAKE_API_BASE,
    role: 'seller',
    auth: { kind: 'api-key', secret: new Secret(FAKE_SELLER_KEY) },
  });

export const oauthConnection = (name = 'oauth', secret: string = FAKE_CLIENT_SECRET): Connection =>
  makeConnection({
    name,
    apiBase: FAKE_API_BASE,
    role: 'operator',
    auth: {
      kind: 'oauth2',
      clientId: FAKE_CLIENT_ID,
      clientSecret: new Secret(secret),
      tokenUrl: FAKE_TOKEN_URL,
    },
  });

export interface TestContextOptions {
  readonly fetch: FetchLike;
  readonly connections?: readonly Connection[];
  readonly limits?: Partial<Limits>;
  readonly grantedTools?: readonly string[];
  readonly tokenCache?: TtlCache<string>;
  readonly now?: number;
}

/** A context like the stdio host builds, with fresh caches per test. */
export function testContext(options: TestContextOptions): ToolContext {
  const limits = { ...DEFAULT_LIMITS, ...options.limits };
  const clock = options.now === undefined ? systemClock : { now: () => options.now as number };
  return {
    requestId: '0123456789abcdef',
    clock,
    random: webCryptoRandom,
    logger: silentLogger,
    budget: createBudget(limits.callBudget),
    limits,
    connections: new ConnectionSet(options.connections ?? [operatorConnection(), sellerConnection()]),
    services: {
      fetch: options.fetch,
      limiters: new LimiterPool(3),
      callConcurrency: 3,
      metadataCache: new TtlCache({ max: 50, ttlMs: 60_000, clock: systemClock }),
      tokenCache:
        options.tokenCache ?? new TtlCache<string>({ max: 10, ttlMs: 3_600_000, clock: systemClock }),
    },
    grantedTools: options.grantedTools ?? [],
  };
}
