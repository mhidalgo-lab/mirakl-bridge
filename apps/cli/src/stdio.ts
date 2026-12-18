// SPDX-License-Identifier: Apache-2.0
// stdio mode: one MCP connection per process, one fresh context per tool call. stdout carries only MCP frames:
// logs go to stderr through the redacting logger.
import {
  budgetCeiling,
  buildMcpServer,
  CORE_TOOLS,
  ConnectionSet,
  createBudget,
  createLogger,
  defineTool,
  ErrorCode,
  type FetchLike,
  LimiterPool,
  type Logger,
  MbError,
  makeConnection,
  newRequestId,
  outboundFetch,
  Secret,
  systemClock,
  type ToolContext,
  type ToolDefinition,
  ToolRegistry,
  TtlCache,
  webCryptoRandom,
} from '@mirakl-bridge/core';
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { z } from 'zod';
import { ConfigError, type LoadedConfig, type ServerConfig } from './config.ts';

export const SETUP_HINT =
  'Set MB_URL (your Mirakl instance, e.g. https://your-marketplace.mirakl.net) and one credential in the env block of your MCP client: MB_API_KEY for a shop (seller) API key, MB_TOKEN for an operator token, or MB_OAUTH_CLIENT_ID and MB_OAUTH_CLIENT_SECRET for an operator OAuth client. Then restart the server. See docs/guide/configuration.md.';

/** The only tool of an unconfigured server: it says what to set. */
export const setupTool: ToolDefinition = defineTool({
  name: 'whoami',
  title: 'Check connection and credential',
  description:
    'Show which Mirakl instance and credential this server uses. This server is not configured yet: the result explains which settings to add. Not paged.',
  kind: 'read',
  group: 'core',
  roles: ['operator', 'seller'],
  shopScope: 'global',
  cost: 0,
  inputSchema: z.object({}),
  async handler() {
    throw new MbError(ErrorCode.ConfigMissing, 'mirakl-bridge is not configured yet.', {
      hint: SETUP_HINT,
    });
  },
}) as unknown as ToolDefinition;

/** The tools this configuration serves; an unknown name in MB_TOOLS fails startup and lists the valid ones. */
export function selectTools(config: ServerConfig): ToolDefinition[] {
  return selectToolsAndHidden(config).tools;
}

/** The tools served, and the granted tools the call budget hides (named by `whoami`). */
export function selectToolsAndHidden(config: ServerConfig): {
  tools: ToolDefinition[];
  hidden: string[];
  budgetReason?: string;
} {
  const registry = new ToolRegistry();
  for (const tool of CORE_TOOLS) registry.register(tool);
  const valid = registry.list().map((t) => t.name);
  const unknown = (config.tools ?? []).filter((t) => !valid.includes(t));
  if (unknown.length > 0) {
    throw new ConfigError(
      `Unknown tool${unknown.length === 1 ? '' : 's'} in MB_TOOLS: ${unknown.join(', ')}. Valid tools: ${valid.join(', ')}.`,
    );
  }
  const base = {
    groups: config.groups,
    roles: new Set(config.connections.map((c) => c.role)),
    ...(config.tools === undefined ? {} : { allowed: config.tools }),
  };
  // Same as the team server: one request of the call budget stays for an OAuth token exchange (ADR-0009).
  const { maxCost, budgetReason } = budgetCeiling(
    config.limits.callBudget,
    config.connections.some((c) => c.auth.kind === 'oauth2'),
  );
  return {
    tools: registry.select({ ...base, maxCost }),
    hidden: registry.hiddenByBudget({ ...base, maxCost }).map((t) => t.name),
    ...(budgetReason === undefined ? {} : { budgetReason }),
  };
}

export interface Services {
  readonly fetch: FetchLike;
  readonly logger: Logger;
}

/** A context factory: shared services for the process, a fresh budget and request id per call. */
export function contextFactory(config: ServerConfig, services: Services): () => ToolContext {
  const connections = new ConnectionSet(config.connections, config.defaultConnection);
  const shared = {
    fetch: services.fetch,
    limiters: new LimiterPool(config.concurrency),
    metadataCache: new TtlCache<unknown>({ max: 200, ttlMs: 10 * 60_000, clock: systemClock }),
    tokenCache: new TtlCache<string>({ max: 50, ttlMs: 60 * 60_000, clock: systemClock }),
  };
  return () => ({
    requestId: newRequestId(webCryptoRandom),
    clock: systemClock,
    random: webCryptoRandom,
    logger: services.logger,
    budget: createBudget(config.limits.callBudget),
    limits: config.limits,
    connections,
    services: shared,
    grantedTools: [],
    ...(config.endpointOverride === undefined ? {} : { endpointOverride: config.endpointOverride }),
  });
}

export interface StdioHandle {
  close(): Promise<void>;
}

export function startStdio(
  config: LoadedConfig,
  options: { fetch?: FetchLike; logger?: Logger } = {},
): StdioHandle {
  const logger = options.logger ?? createLogger({ level: config.logLevel });
  if (config.kind === 'setup') {
    logger.warn('not configured: serving the setup tool only', { hint: SETUP_HINT });
    const ctx = contextFactory(
      {
        kind: 'ready',
        source: 'env',
        connections: [
          makeConnection({
            name: 'setup',
            apiBase: 'https://not-configured.mirakl.net/api',
            role: 'operator',
            auth: { kind: 'bearer', secret: new Secret('not-configured') },
          }),
        ],
        defaultConnection: 'setup',
        tools: undefined,
        groups: ['core'],
        limits: {
          defaultRows: 1,
          maxRows: 1,
          maxOutputRows: 1,
          maxResponseBytes: 65_536,
          requestTimeoutMs: 1_000,
          callBudget: 0,
        },
        concurrency: 1,
        logLevel: config.logLevel,
        endpointOverride: undefined,
      },
      { fetch: async () => new Response(null, { status: 503 }), logger },
    );
    return serveStdio(() => buildMcpServer({ tools: [setupTool], contextFor: ctx }));
  }
  const { tools, hidden, budgetReason } = selectToolsAndHidden(config);
  if (config.endpointOverride !== undefined) {
    logger.warn('MB_TEST_ENDPOINT is set: every request goes to a local test endpoint, not to Mirakl');
  }
  logger.info('serving', {
    tools: tools.length,
    source: config.source,
    connections: config.connections.map((c) => `${c.name} (${c.role})`),
  });
  const contextFor = contextFactory(config, { fetch: options.fetch ?? outboundFetch, logger });
  return serveStdio(() =>
    buildMcpServer({
      tools,
      hiddenByBudget: hidden,
      ...(budgetReason === undefined ? {} : { budgetReason }),
      toolsAdvice: 'Add the tools with MB_TOOLS and MB_GROUPS, then restart the server.',
      contextFor,
      // The event carries argument names only, never values (ToolCallEvent.argNames).
      onToolCall: (e) => logger.info('tool call', { ...e }),
    }),
  );
}
