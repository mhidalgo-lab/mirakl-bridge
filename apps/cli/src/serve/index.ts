// SPDX-License-Identifier: Apache-2.0
// `mirakl-bridge serve`: the team server on Node (ADR-0012, ADR-0018). Hono's `app.fetch` is served by a small
// `node:http` adapter (node-http.ts) that hands the socket to the app, so the client address comes from the connection
// and never from a forwarding header. Logs go to stderr.

import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { assuranceWarnings } from '@mirakl-bridge/auth';
import { createLogger, type Logger } from '@mirakl-bridge/core';
import { createApp, HostedTasks, purgeAudit } from '@mirakl-bridge/http-app';
import type { Storage } from '@mirakl-bridge/storage';
import { ConfigError, type Env } from '../config.ts';
import { startProcessTelemetry } from '../telemetry.ts';
import { openRuntime } from './boot.ts';
import { isLoopbackHost, parseServeEnv } from './env.ts';
import { createNodeServer } from './node-http.ts';

const PURGE_EVERY_MS = 6 * 60 * 60 * 1000;
const SHUTDOWN_GRACE_MS = 10_000;
/** Expired task results are deleted this often (ADR-0030). */
const TASK_PURGE_EVERY_MS = 60_000;
/** Rows one tick deletes at most: more than a minute of new tasks can make. */
const TASK_PURGE_BATCH = 500;

export interface ServeHandle {
  readonly host: string;
  readonly port: number;
  readonly publicUrl: string;
  close(): Promise<void>;
}

export interface ServeOptions {
  readonly logger?: Logger;
  readonly resolve?: (hostname: string) => Promise<string[]>;
}

async function countWorkspaces(storage: Storage): Promise<number> {
  let n = 0;
  let after: string | undefined;
  do {
    const page = await storage.workspaces.list({ limit: 100, ...(after === undefined ? {} : { after }) });
    n += page.items.length;
    after = page.next;
  } while (after !== undefined);
  return n;
}

/** Boots the server; throws `ConfigError` (a message safe to print) when it must not start. */
export async function startServe(env: Env, options: ServeOptions = {}): Promise<ServeHandle> {
  const config = parseServeEnv(env, { mode: 'serve' });
  const logger = options.logger ?? createLogger({ level: config.logLevel });
  const runtime = await openRuntime(config, {
    verify: true,
    logger,
    ...(options.resolve === undefined ? {} : { resolve: options.resolve }),
  });
  const { storage } = runtime;
  // Self-monitoring (ADR-0029): off unless MB_OTEL is on.
  const telemetry =
    config.telemetry === undefined
      ? undefined
      : startProcessTelemetry(config.telemetry, { host: 'serve', logger });
  const deps = telemetry === undefined ? runtime.deps : { ...runtime.deps, telemetry };
  let server: Server | undefined;
  try {
    const tasks = config.tasks
      ? new HostedTasks({
          storage,
          keyring: deps.keyring,
          clock: deps.clock,
          random: deps.random,
          logger,
        })
      : undefined;
    const app = createApp(tasks === undefined ? deps : { ...deps, tasks });
    if (tasks !== undefined)
      logger.warn(
        'MB_TASKS is on: offer exports and reports may run as MCP Tasks for clients that ask (experimental)',
      );
    const publicUrl = new URL(config.app.publicUrl);
    if (publicUrl.protocol === 'http:' && !isLoopbackHost(publicUrl.hostname))
      logger.warn(
        'MB_PUBLIC_URL is http, not https: device tokens travel in clear text unless a TLS-terminating proxy in front of this server makes clients use https. Put TLS in front of it and set MB_PUBLIC_URL to the https address.',
      );
    if (config.app.testMode)
      logger.warn('MB_TEST_MODE is on: loopback instances are allowed. Never use this in production.');
    if (config.endpointOverride !== undefined)
      logger.warn('MB_TEST_ENDPOINT is set: every request goes to a local test endpoint, not to Mirakl.');

    if (config.app.identity !== undefined)
      for (const warning of assuranceWarnings(config.app.identity)) logger.warn(warning);

    // Plain HTTP only: TLS is the reverse proxy's job (ADR-0012).
    const http = createNodeServer(
      (request, nodeEnv) => app.fetch(request, nodeEnv),
      (error) => logger.error('request handler failed', { error }),
    );
    server = http;
    http.listen(config.listen.port, config.listen.host);
    await new Promise<void>((resolve, reject) => {
      http.once('listening', resolve);
      http.once('error', (error: NodeJS.ErrnoException) =>
        reject(
          new ConfigError(
            `Cannot listen on ${config.listen.host}:${config.listen.port} (${error.code ?? 'error'}). Check MB_LISTEN: the port may be in use or the address not available.`,
          ),
        ),
      );
    });
    const port = (http.address() as AddressInfo).port;

    const purge = async (): Promise<void> => {
      try {
        const deleted = await purgeAudit(
          storage,
          config.app.auditRetentionDays,
          deps.clock.now(),
          undefined,
          config.app.identity?.sessionIdleMs,
        );
        if (deleted > 0)
          logger.info('audit purge', { deleted, retentionDays: config.app.auditRetentionDays });
      } catch (error) {
        logger.error('audit purge failed', { error });
      }
    };
    await purge();
    const timer = setInterval(() => void purge(), PURGE_EVERY_MS);
    timer.unref();
    // With MB_TASKS off too: results made while it was on still leave after their 15 minutes.
    const taskTimer = setInterval(
      () =>
        void storage.tasks
          .purge(deps.clock.now(), TASK_PURGE_BATCH)
          .catch((error) => logger.error('task purge failed', { error })),
      TASK_PURGE_EVERY_MS,
    );
    taskTimer.unref();

    logger.info('serving', {
      listen: `${config.listen.host}:${port}`,
      publicUrl: config.app.publicUrl,
      workspaces: await countWorkspaces(storage),
    });

    let closing: Promise<void> | undefined;
    const close = (): Promise<void> => {
      closing ??= (async () => {
        clearInterval(timer);
        clearInterval(taskTimer);
        // Running tasks are stopped and recorded while storage is still open.
        const tasksStopped = tasks?.close();
        const stopped = new Promise<void>((resolve) => http.close(() => resolve()));
        http.closeIdleConnections();
        const force = setTimeout(() => http.closeAllConnections(), SHUTDOWN_GRACE_MS);
        force.unref();
        await stopped;
        clearTimeout(force);
        await tasksStopped;
        await telemetry?.shutdown();
        await runtime.close();
      })();
      return closing;
    };
    return { host: config.listen.host, port, publicUrl: config.app.publicUrl, close };
  } catch (error) {
    // Failed after the socket may be open (a purge or count error): do not leave a listening server behind.
    if (server?.listening === true) {
      const open = server;
      await new Promise<void>((resolve) => {
        open.close(() => resolve());
        open.closeAllConnections();
      });
    }
    await telemetry?.shutdown();
    await runtime.close().catch(() => undefined);
    throw error;
  }
}

/** The command: starts the server and stops it on SIGINT or SIGTERM. */
export async function runServe(env: Env): Promise<void> {
  const handle = await startServe(env);
  const stop = (signal: string): void => {
    process.stderr.write(`${JSON.stringify({ level: 'info', msg: 'shutting down', signal })}\n`);
    handle.close().then(
      () => {
        process.exitCode = 0;
      },
      () => {
        process.exitCode = 1;
      },
    );
  };
  process.once('SIGINT', () => stop('SIGINT'));
  process.once('SIGTERM', () => stop('SIGTERM'));
}
