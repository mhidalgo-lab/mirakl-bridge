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
  createMemoryTaskHosting,
  defineTool,
  ErrorCode,
  type FetchLike,
  LimiterPool,
  type Logger,
  MbError,
  MemoryWriteApprovals,
  makeConnection,
  newRequestId,
  outboundFetch,
  QueryCache,
  Secret,
  systemClock,
  type ToolContext,
  type ToolDefinition,
  ToolRegistry,
  TtlCache,
  type WriteApprovals,
  webCryptoRandom,
} from '@mirakl-bridge/core';
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { z } from 'zod';
import { ConfigError, type LoadedConfig, type ServerConfig } from './config.ts';
import { exportOnExit, startProcessTelemetry } from './telemetry.ts';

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
    ...(config.writes === undefined ? {} : { writes: true }),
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
  /** The process's write approvals (one per process); absent: writes are off. */
  readonly writes?: WriteApprovals;
}

/**
 * One approvals store for the whole process, when writes are on (ADR-0024): approvals are asked in the client, the
 * daily allowance is shared by every call, and audit events go to the logger (stderr).
 */
export function writeApprovalsFor(config: ServerConfig, logger: Logger): WriteApprovals | undefined {
  if (config.writes === undefined) return undefined;
  return new MemoryWriteApprovals({
    clock: systemClock,
    random: webCryptoRandom,
    logger,
    policy: 'client',
    dailyLimit: config.writes.dailyLimit,
    priceChangePct: config.writes.priceChangePct,
    carrierDomains: config.writes.carrierDomains,
  });
}

/** A context factory: shared services for the process, a fresh budget and request id per call. */
export function contextFactory(config: ServerConfig, services: Services): () => ToolContext {
  const connections = new ConnectionSet(config.connections, config.defaultConnection);
  const shared = {
    ...(config.cache === true ? { queryCache: new QueryCache({ clock: systemClock }) } : {}),
    fetch: services.fetch,
    limiters: new LimiterPool(config.concurrency),
    callConcurrency: config.concurrency,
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
    ...(services.writes === undefined ? {} : { writes: services.writes }),
    ...(config.endpointOverride === undefined ? {} : { endpointOverride: config.endpointOverride }),
  });
}

export interface StdioHandle {
  close(): Promise<void>;
}

export function startStdio(
  config: LoadedConfig,
  options: { fetch?: FetchLike; logger?: Logger; telemetryFetch?: FetchLike } = {},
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
  const writes = writeApprovalsFor(config, logger);
  if (writes !== undefined) {
    logger.warn(
      'write tools are on (experimental, unverified): each write is approved by a person in the client, at most per day as set by MB_WRITE_LIMIT',
      { dailyLimit: config.writes?.dailyLimit },
    );
  }
  const contextFor = contextFactory(config, {
    fetch: options.fetch ?? outboundFetch,
    logger,
    ...(writes === undefined ? {} : { writes }),
  });
  // Self-monitoring (ADR-0029): off unless MB_OTEL is on.
  const telemetry =
    config.telemetry === undefined
      ? undefined
      : startProcessTelemetry(config.telemetry, {
          host: 'stdio',
          logger,
          ...(options.telemetryFetch === undefined ? {} : { fetch: options.telemetryFetch }),
        });
  if (telemetry !== undefined)
    logger.info('telemetry is on: exporting OTLP', { signals: config.telemetry?.signals });
  const tasks = config.tasks === true ? createMemoryTaskHosting({ logger }) : undefined;
  if (tasks !== undefined)
    logger.warn(
      'MB_TASKS is on: offer exports and reports may run as MCP Tasks for clients that ask (experimental)',
    );
  const handle = serveStdio(() =>
    buildMcpServer({
      tools,
      ...(telemetry === undefined ? {} : { telemetry: telemetry.observer }),
      ...(tasks === undefined ? {} : { tasks }),
      hiddenByBudget: hidden,
      ...(budgetReason === undefined ? {} : { budgetReason }),
      toolsAdvice: 'Add the tools with MB_TOOLS and MB_GROUPS, then restart the server.',
      contextFor,
      // stdio is a session: the SDK shim can ask a 2025-era client for an approval (ADR-0024).
      sessionful: true,
      ...(config.views === true ? { views: true } : {}),
      ...(config.outputSchemas === true ? { outputSchemas: true } : {}),
      // The event carries argument names only, never values (ToolCallEvent.argNames).
      onToolCall: (e) => logger.info('tool call', { ...e }),
    }),
  );
  if (telemetry === undefined && tasks === undefined) return handle;
  const detach = telemetry === undefined ? undefined : exportOnExit(telemetry);
  // The client closed the pipe: nobody can poll any more, so running work stops and the process can exit.
  if (tasks !== undefined) process.stdin.once('end', () => void tasks.close());
  return {
    async close() {
      detach?.();
      // Tasks first: a task stopped here is still reported to telemetry.
      await tasks?.close();
      await handle.close();
      await telemetry?.shutdown();
    },
  };
}
