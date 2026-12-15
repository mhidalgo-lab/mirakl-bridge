// SPDX-License-Identifier: Apache-2.0
// The few workerd modules the Worker and its tests use, typed by hand: the full Workers type package clashes with the
// DOM and Node types the shared Phase 2 suites compile against.
declare module 'cloudflare:workers' {
  export const env: Record<string, unknown>;
  export const exports: Record<string, unknown>;

  /** SQLite storage of a Durable Object (`ctx.storage.sql`). */
  export interface DurableObjectSqlCursor {
    toArray(): Record<string, unknown>[];
  }
  export interface DurableObjectState {
    readonly storage: {
      readonly sql: { exec(query: string, ...bindings: unknown[]): DurableObjectSqlCursor };
      transactionSync<T>(closure: () => T): T;
    };
    blockConcurrencyWhile<T>(callback: () => Promise<T>): Promise<T>;
  }
  /** Base class of a Durable Object with RPC methods. */
  export class DurableObject<Env = unknown> {
    protected ctx: DurableObjectState;
    protected env: Env;
    constructor(ctx: DurableObjectState, env: Env);
  }
}
