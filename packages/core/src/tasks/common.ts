// SPDX-License-Identifier: Apache-2.0
// MCP Tasks (ADR-0030, experimental, off unless a host turns it on): which tools may run as a task, the limits, and
// what a host provides. A client that declares the `io.modelcontextprotocol/tasks` extension on a call to one of these
// tools gets a task handle back and polls `tasks/get`; every other call is answered as before.
import type { CallToolResult, ServerContext } from '@modelcontextprotocol/server';
import type { TasksExtension, TaskToolResult } from '@modelcontextprotocol/server/ext/tasks';
import type { Budget, ToolContext } from '../context.ts';
import { ErrorCode, MbError, toToolErrorResult } from '../errors.ts';
import type { ToolDefinition } from '../tool.ts';

/** The only tools that may run as a task: the offer export and the composite reports. All read-only. */
export const TASK_TOOLS: readonly string[] = Object.freeze([
  'list_offers',
  'report_import_triage',
  'report_orders_at_risk',
  'report_shop_health',
  'report_what_changed',
]);

export function isTaskCapable(def: Pick<ToolDefinition, 'name' | 'kind' | 'write'>): boolean {
  return def.kind === 'read' && def.write === undefined && TASK_TOOLS.includes(def.name);
}

export interface TaskLimits {
  /** How long a task and its result are kept, from creation. */
  readonly ttlMs: number;
  /** Longest a task's work may run. */
  readonly timeLimitMs: number;
  /** Polling hint given to the client. */
  readonly pollIntervalMs: number;
  /** Tasks one person may have running. */
  readonly runningPerPerson: number;
  /** Tasks one process runs at once. */
  readonly runningPerProcess: number;
  /** Unexpired tasks (running or finished) one person may have. */
  readonly storedPerPerson: number;
  /** Largest result kept, in bytes of its JSON. */
  readonly resultBytes: number;
}

export const TASK_LIMITS: TaskLimits = Object.freeze({
  ttlMs: 15 * 60_000,
  timeLimitMs: 5 * 60_000,
  pollIntervalMs: 5_000,
  runningPerPerson: 3,
  runningPerProcess: 8,
  storedPerPerson: 20,
  resultBytes: 1024 * 1024,
});

/** What a task's work is given. */
export interface TaskControl {
  /** Aborted on cancel, time limit, lost access and shutdown: upstream requests and waits stop. */
  readonly signal: AbortSignal;
  /** Told after each upstream request is budgeted, with the number so far. */
  progress(upstreamRequests: number): void;
}

/** One tool call to be run as a task. */
export interface TaskWork {
  readonly tool: string;
  readonly requestId: string;
  readonly argNames: readonly string[];
  /** The call's upstream budget, for status messages. */
  readonly callBudget: number;
  /** Runs the tool. Never throws: a tool failure is a result with `isError`. */
  run(control: TaskControl): Promise<CallToolResult>;
}

/** What a host that serves tasks provides to `buildMcpServer`. */
export interface TaskHosting {
  /** The SDK extension that answers `tasks/get`, `tasks/update` and `tasks/cancel`. */
  readonly extension: TasksExtension;
  /**
   * Creates a task for this call and starts its work; returns the handle the tool answers with. Throws `MbError` when
   * a cap refuses it (nothing runs then).
   */
  start(sdk: ServerContext, work: TaskWork): Promise<TaskToolResult>;
}

/** Status messages are fixed text and numbers: never an argument, a name or anything read upstream. */
export const STATUS_STARTED = 'Started.';
export const STATUS_DONE = 'Finished.';
export const STATUS_DONE_ERROR = 'Finished with an error: the result explains it.';
export const STATUS_CANCELLED = 'Cancelled by the client.';
export const STATUS_TIME_LIMIT = 'The task ran longer than this server allows.';
export const STATUS_SHUTDOWN = 'The server stopped before the task finished.';
export const STATUS_LOST = 'The server stopped working on this task before it finished.';
export const STATUS_ACCESS_ENDED = 'Access ended while the task was running.';
export const STATUS_UNREADABLE = 'The result can no longer be read. Run the tool again.';

export const progressStatus = (used: number, budget: number): string =>
  `Reading from Mirakl: ${used} upstream request(s) so far, at most ${budget}.`;

export function capError(which: 'running' | 'stored' | 'process' | 'closed'): MbError {
  const message = {
    running: 'You already have as many tasks running as this server allows.',
    stored: 'You have too many recent tasks on this server.',
    process: 'This server is running as many tasks as it can.',
    closed: 'This server is shutting down.',
  }[which];
  return new MbError(ErrorCode.RateLimited, message, {
    hint:
      which === 'stored'
        ? 'Wait a few minutes until old results expire, then try again.'
        : 'Wait for a running task to finish, or cancel one, then try again.',
    details: { limit: `tasks-${which}` },
    localDetails: true,
  });
}

/** The context of a task: its own signal in place of the request's, and a budget that reports each request. */
export function taskContext(ctx: ToolContext, control: TaskControl): ToolContext {
  const inner = ctx.budget;
  const budget: Budget = {
    get limit() {
      return inner.limit;
    },
    get used() {
      return inner.used;
    },
    get remaining() {
      return inner.remaining;
    },
    canSpend: (n) => inner.canSpend(n),
    spend(n, what) {
      inner.spend(n, what);
      control.progress(inner.used);
    },
  };
  return Object.freeze({ ...ctx, budget, signal: control.signal });
}

/** `result`, or an error result when it is larger than a task may keep. */
export function capTaskResult(result: CallToolResult, maxBytes: number, requestId: string): CallToolResult {
  if (new TextEncoder().encode(JSON.stringify(result)).length <= maxBytes) return result;
  return toToolErrorResult(
    new MbError(
      ErrorCode.LimitResponseTooLarge,
      'The result is larger than a task may keep, so it was dropped.',
      {
        hint: 'Ask for fewer rows (limit) or a narrower question.',
      },
    ),
    requestId,
  );
}

export interface TimedSignal {
  readonly signal: AbortSignal;
  readonly timedOut: () => boolean;
  dispose(): void;
}

/** Aborts when any of `signals` does, or after `ms`. */
export function timedSignal(signals: readonly AbortSignal[], ms: number): TimedSignal {
  const timer = new AbortController();
  const handle = setTimeout(() => timer.abort(), ms);
  return {
    signal: AbortSignal.any([timer.signal, ...signals]),
    timedOut: () => timer.signal.aborted,
    dispose: () => clearTimeout(handle),
  };
}
