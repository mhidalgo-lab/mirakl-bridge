// SPDX-License-Identifier: Apache-2.0
// MCP Tasks on the team server (ADR-0030, Node only): the records live in our storage, so any process sharing the
// database answers `tasks/get` and `tasks/cancel`; the work runs in the process that took the call. Every task is bound
// to its owner; a running one renews a lease, and each renewal checks that the access behind it still exists.

import type { Keyring } from '@mirakl-bridge/auth';
import { seal, unseal } from '@mirakl-bridge/auth';
import {
  type Clock,
  capError,
  capTaskResult,
  type Logger,
  progressStatus,
  type Random,
  STATUS_ACCESS_ENDED,
  STATUS_CANCELLED,
  STATUS_DONE,
  STATUS_DONE_ERROR,
  STATUS_LOST,
  STATUS_SHUTDOWN,
  STATUS_STARTED,
  STATUS_TIME_LIMIT,
  STATUS_UNREADABLE,
  TASK_LIMITS,
  type TaskHosting,
  type TaskLimits,
  type TaskWork,
  timedSignal,
} from '@mirakl-bridge/core';
import type { NewAuditRecord, Storage, TaskCredential, TaskOwner, TaskRecord } from '@mirakl-bridge/storage';
import {
  type CreateTaskParams,
  type DetailedTask,
  type Task,
  type TaskStore,
  TasksExtension,
  type TaskToolResult,
} from '@modelcontextprotocol/server/ext/tasks';
import type { ToolAuditContext } from './audit.ts';

/** How often a running task renews its lease, and so how long revoked access keeps work going at most. */
export const TASK_HEARTBEAT_MS = 2_000;
/** A lease not renewed for this long means the process is gone. */
export const TASK_LEASE_MS = 15_000;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const INTERNAL_ERROR = -32603;

export interface HostedTasksDeps {
  readonly storage: Storage;
  readonly keyring: Keyring;
  readonly clock: Clock;
  readonly random: Random;
  readonly logger: Logger;
  readonly limits?: Partial<TaskLimits>;
  readonly heartbeatMs?: number;
  readonly leaseMs?: number;
}

/** What one request may do with tasks: who it is, and what to record about the work it starts. */
export interface TaskRequest {
  readonly owner: TaskOwner;
  /** The credential the request resolved: work stops once it is removed or replaced. */
  readonly credential: TaskCredential;
  readonly audit: ToolAuditContext;
  readonly requestId: string;
}

/** Additional data of a sealed result: it opens only for the record it was sealed for. */
const resultAad = (r: Pick<TaskRecord, 'id' | 'userId' | 'workspaceId'>): string =>
  `task|${r.id}|${r.userId}|${r.workspaceId}`;

export class HostedTasks {
  readonly #deps: HostedTasksDeps;
  readonly #limits: TaskLimits;
  readonly #heartbeatMs: number;
  readonly #leaseMs: number;
  readonly #closing = new AbortController();
  /** Task id to the controller that stops its work in this process. */
  readonly #running = new Map<string, AbortController>();
  readonly #work = new Set<Promise<void>>();
  #slots = 0;
  /** Work of one person not finished yet, cancelled work included until it has really stopped. */
  readonly #unfinished = new Map<string, number>();

  constructor(deps: HostedTasksDeps) {
    this.#deps = deps;
    this.#limits = { ...TASK_LIMITS, ...deps.limits };
    this.#heartbeatMs = deps.heartbeatMs ?? TASK_HEARTBEAT_MS;
    this.#leaseMs = deps.leaseMs ?? TASK_LEASE_MS;
  }

  /** Stops every task of this process, records each as failed, and waits for that. */
  async close(): Promise<void> {
    this.#closing.abort();
    await Promise.allSettled([...this.#work]);
  }

  /** The hosting of one request. `onEnd` records a finished call (audit and quota) and must not throw. */
  forRequest(
    request: TaskRequest,
    onEnd: () => Promise<void>,
  ): { readonly hosting: TaskHosting; readonly started: () => boolean } {
    let started = false;
    let created: string | undefined;
    let work: TaskWork | undefined;
    const store: TaskStore = {
      create: async (params) => {
        const task = await this.#create(request, work as TaskWork, params);
        created = task.taskId;
        return task;
      },
      get: (taskId) => this.#get(request, taskId),
      // No tool asks for input: an answer to a task that exists is acknowledged and ignored.
      update: async (taskId) => (await this.#get(request, taskId)) !== undefined,
      cancel: (taskId) => this.#cancel(request, taskId),
    };
    const extension = new TasksExtension(store);
    const hosting: TaskHosting = {
      extension,
      start: async (sdk, w): Promise<TaskToolResult> => {
        if (this.#closing.signal.aborted) throw capError('closed');
        const { userId } = request.owner;
        // Storage counts `working` rows only; a cancelled task still holds its slot here until its work ends.
        if ((this.#unfinished.get(userId) ?? 0) >= this.#limits.runningPerPerson) throw capError('running');
        if (this.#slots >= this.#limits.runningPerProcess) throw capError('process');
        this.#take(userId, 1);
        work = w;
        let handle: TaskToolResult;
        try {
          handle = await extension.create(sdk, {
            ttlMs: this.#limits.ttlMs,
            pollIntervalMs: this.#limits.pollIntervalMs,
          });
        } catch (error) {
          this.#take(userId, -1);
          throw error;
        }
        started = true;
        const id = created as string;
        const run: Promise<void> = this.#execute(request, id, w, onEnd).finally(() => {
          this.#take(userId, -1);
          this.#running.delete(id);
          this.#work.delete(run);
        });
        this.#work.add(run);
        return handle;
      },
    };
    return { hosting, started: () => started };
  }

  #take(userId: string, n: 1 | -1): void {
    this.#slots += n;
    const mine = (this.#unfinished.get(userId) ?? 0) + n;
    if (mine > 0) this.#unfinished.set(userId, mine);
    else this.#unfinished.delete(userId);
  }

  #row(request: TaskRequest, action: string, outcome: NewAuditRecord['outcome']): NewAuditRecord {
    return {
      at: this.#deps.clock.now(),
      kind: 'tool',
      action,
      outcome,
      userId: request.audit.userId,
      tokenId: request.audit.tokenId,
      workspaceId: request.audit.workspaceId,
      requestId: request.requestId,
      ...(request.audit.passThrough ? { passThrough: true } : {}),
    };
  }

  async #create(request: TaskRequest, work: TaskWork, params: CreateTaskParams): Promise<Task> {
    const now = this.#deps.clock.now();
    const ttlMs = params.ttlMs ?? this.#limits.ttlMs;
    const id = crypto.randomUUID();
    const outcome = await this.#deps.storage.tasks.create(
      {
        ...request.owner,
        id,
        tool: work.tool,
        statusMessage: STATUS_STARTED,
        expiresAt: now + ttlMs,
        leaseExpiresAt: now + this.#leaseMs,
      },
      now,
      { running: this.#limits.runningPerPerson, stored: this.#limits.storedPerPerson },
      { ...this.#row(request, `tasks.create.${work.tool}`, 'ok'), argNames: [...work.argNames] },
    );
    if (outcome !== 'created') throw capError(outcome === 'running-cap' ? 'running' : 'stored');
    return {
      taskId: id,
      status: 'working',
      statusMessage: STATUS_STARTED,
      createdAt: new Date(now).toISOString(),
      lastUpdatedAt: new Date(now).toISOString(),
      ttlMs,
      ...(params.pollIntervalMs === undefined ? {} : { pollIntervalMs: params.pollIntervalMs }),
    };
  }

  async #get(request: TaskRequest, taskId: string): Promise<DetailedTask | undefined> {
    if (!UUID.test(taskId)) return undefined;
    const record = await this.#deps.storage.tasks.get(taskId, request.owner, this.#deps.clock.now(), {
      message: STATUS_LOST,
      audit: (r) => ({
        ...this.#row(request, `tasks.lost.${r.tool}`, 'error'),
        requestId: request.requestId,
      }),
    });
    if (record === undefined) return undefined;
    const base = {
      taskId: record.id,
      statusMessage: record.statusMessage,
      createdAt: new Date(record.createdAt).toISOString(),
      lastUpdatedAt: new Date(record.updatedAt).toISOString(),
      ttlMs: record.expiresAt - record.createdAt,
      pollIntervalMs: this.#limits.pollIntervalMs,
    };
    if (record.status === 'working') return { ...base, status: 'working' };
    if (record.status === 'cancelled') return { ...base, status: 'cancelled' };
    const failed = (message: string): DetailedTask => ({
      ...base,
      status: 'failed',
      statusMessage: message,
      error: { code: INTERNAL_ERROR, message },
    });
    if (record.status === 'failed') return failed(record.statusMessage);
    if (record.result === undefined) return failed(STATUS_UNREADABLE);
    try {
      const text = (await unseal(this.#deps.keyring, record.result, resultAad(record))).reveal();
      return { ...base, status: 'completed', result: JSON.parse(text) as Record<string, unknown> };
    } catch (error) {
      this.#deps.logger.warn('a task result could not be opened', { error });
      return failed(STATUS_UNREADABLE);
    }
  }

  async #cancel(request: TaskRequest, taskId: string): Promise<boolean> {
    if (!UUID.test(taskId)) return false;
    const outcome = await this.#deps.storage.tasks.cancel(
      taskId,
      request.owner,
      this.#deps.clock.now(),
      STATUS_CANCELLED,
      (r) => this.#row(request, `tasks.cancel.${r.tool}`, 'ok'),
    );
    // Work in another process stops at its next heartbeat.
    if (outcome === 'cancelled') this.#running.get(taskId)?.abort();
    return outcome !== 'missing';
  }

  async #execute(
    request: TaskRequest,
    id: string,
    work: TaskWork,
    onEnd: () => Promise<void>,
  ): Promise<void> {
    const { storage, clock, keyring, random } = this.#deps;
    const logger = this.#deps.logger.child({ requestId: request.requestId, tool: work.tool, taskId: id });
    const stop = new AbortController();
    this.#running.set(id, stop);
    const bound = timedSignal([stop.signal, this.#closing.signal], this.#limits.timeLimitMs);

    let renewed = clock.now();
    const beat = async (message?: string): Promise<void> => {
      const now = clock.now();
      try {
        const state = await storage.tasks.beat(
          id,
          now,
          now + this.#leaseMs,
          request.credential,
          STATUS_ACCESS_ENDED,
          message,
        );
        if (state === 'running') renewed = now;
        else stop.abort();
      } catch (error) {
        logger.error('task heartbeat failed', { error });
        // Without storage neither cancellation nor revocation can be seen: stop when the lease is over.
        if (now - renewed >= this.#leaseMs) stop.abort();
      }
    };
    const timer = setInterval(() => void beat(), this.#heartbeatMs);
    try {
      const result = await work.run({
        signal: bound.signal,
        progress: (used) => void beat(progressStatus(used, work.callBudget)),
      });
      clearInterval(timer);
      const now = clock.now();
      if (bound.timedOut())
        await storage.tasks.finish(id, { status: 'failed', statusMessage: STATUS_TIME_LIMIT }, now);
      else if (this.#closing.signal.aborted)
        await storage.tasks.finish(id, { status: 'failed', statusMessage: STATUS_SHUTDOWN }, now);
      else if (!stop.signal.aborted) {
        const kept = capTaskResult(result, this.#limits.resultBytes, work.requestId);
        const aad = resultAad({ id, userId: request.owner.userId, workspaceId: request.owner.workspaceId });
        // False when a cancel, a lapsed lease or a revocation came first: the result is then dropped.
        const stored = await storage.tasks.finish(
          id,
          {
            status: 'completed',
            statusMessage: kept.isError === true ? STATUS_DONE_ERROR : STATUS_DONE,
            result: await seal(keyring, JSON.stringify(kept), aad, random),
            credential: request.credential,
          },
          now,
        );
        // Access that ended after the last beat: record that now, not as a lost server when the lease lapses.
        if (!stored) await beat();
      }
    } catch (error) {
      logger.error('a task could not be recorded', { error });
    } finally {
      clearInterval(timer);
      bound.dispose();
      await onEnd();
    }
  }
}
