// SPDX-License-Identifier: Apache-2.0
// Tasks of a single long-lived process with one user (stdio): the SDK's in-memory store, plus the caps, the time limit
// and a clean shutdown (ADR-0030). Nothing survives the process.
import type { ServerContext } from '@modelcontextprotocol/server';
import {
  InMemoryTaskStore,
  TasksExtension,
  type TaskToolResult,
} from '@modelcontextprotocol/server/ext/tasks';
import type { Logger } from '../logger.ts';
import {
  capError,
  capTaskResult,
  progressStatus,
  STATUS_SHUTDOWN,
  STATUS_STARTED,
  STATUS_TIME_LIMIT,
  TASK_LIMITS,
  type TaskHosting,
  type TaskLimits,
  type TaskWork,
  timedSignal,
} from './common.ts';

/** JSON-RPC "internal error", the code of a task that failed rather than answered. */
const INTERNAL_ERROR = -32603;

export interface MemoryTaskHosting extends TaskHosting {
  /** Stops all work and forgets every task. */
  close(): Promise<void>;
}

export function createMemoryTaskHosting(options: {
  readonly logger: Logger;
  readonly limits?: Partial<TaskLimits>;
}): MemoryTaskHosting {
  const limits: TaskLimits = { ...TASK_LIMITS, ...options.limits };
  const store = new InMemoryTaskStore();
  const extension = new TasksExtension(store);
  const closing = new AbortController();
  const running = new Set<Promise<void>>();
  /** Task id to the time it expires, for the cap on retained tasks. */
  const kept = new Map<string, number>();
  let starting = 0;

  const execute = async (taskId: string, work: TaskWork): Promise<void> => {
    const handle = store.handle(taskId);
    const bound = timedSignal([handle.signal, closing.signal], limits.timeLimitMs);
    const logger = options.logger.child({ requestId: work.requestId, tool: work.tool, taskId });
    try {
      await handle.status(STATUS_STARTED);
      const result = await work.run({
        signal: bound.signal,
        progress: (used) => void handle.status(progressStatus(used, work.callBudget)).catch(() => undefined),
      });
      if (bound.timedOut()) await handle.fail({ code: INTERNAL_ERROR, message: STATUS_TIME_LIMIT });
      else if (closing.signal.aborted) await handle.fail({ code: INTERNAL_ERROR, message: STATUS_SHUTDOWN });
      // A no-op when the task was cancelled or expired meanwhile: terminal states are final.
      else await handle.complete(capTaskResult(result, limits.resultBytes, work.requestId));
      logger.info('task ended', { cancelled: handle.signal.aborted, timedOut: bound.timedOut() });
    } catch (error) {
      // The store may have dropped the task (expiry, shutdown) between two writes.
      logger.warn('task could not be recorded', { error });
    } finally {
      bound.dispose();
    }
  };

  return {
    extension,
    async start(sdk: ServerContext, work: TaskWork): Promise<TaskToolResult> {
      if (closing.signal.aborted) throw capError('closed');
      const now = Date.now();
      for (const [id, expiresAt] of kept) if (expiresAt <= now) kept.delete(id);
      // One person on stdio: the per-person cap is the tighter one.
      if (running.size + starting >= Math.min(limits.runningPerPerson, limits.runningPerProcess))
        throw capError('running');
      if (kept.size + starting >= limits.storedPerPerson) throw capError('stored');
      starting++;
      try {
        const handle = await extension.create(sdk, {
          ttlMs: limits.ttlMs,
          pollIntervalMs: limits.pollIntervalMs,
        });
        kept.set(handle.taskId, now + limits.ttlMs);
        const run: Promise<void> = execute(handle.taskId, work).finally(() => running.delete(run));
        running.add(run);
        options.logger.info('task created', { tool: work.tool, taskId: handle.taskId });
        return handle;
      } finally {
        starting--;
      }
    },
    async close() {
      closing.abort();
      await Promise.allSettled([...running]);
      store.close();
    },
  };
}
