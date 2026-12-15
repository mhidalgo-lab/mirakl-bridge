// SPDX-License-Identifier: Apache-2.0
// The few workerd test modules these tests use, typed by hand: the full Workers type package clashes with the DOM and
// Node types the shared Phase 2 suites compile against.
declare module 'cloudflare:workers' {
  export const env: Record<string, unknown>;
  export const exports: Record<string, unknown>;
}

declare module 'cloudflare:test' {
  export interface TestExecutionContext {
    waitUntil(promise: Promise<unknown>): void;
    passThroughOnException(): void;
  }
  export function createExecutionContext(): TestExecutionContext;
  export function waitOnExecutionContext(ctx: TestExecutionContext): Promise<void>;
  export function createScheduledController(options?: { cron?: string; scheduledTime?: number }): {
    readonly cron: string;
    readonly scheduledTime: number;
    noRetry(): void;
  };
}
