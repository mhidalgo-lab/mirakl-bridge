// SPDX-License-Identifier: Apache-2.0
// Self-monitoring (ADR-0029): what core tells an observer about one finished tool call. These records are the whole
// input of telemetry, so they hold names from our own catalogue, codes, numbers and times only. There is deliberately
// no field that could carry an argument value, a URL, a host, an identifier of a record or a person, or any text.
import type { ToolGroup } from '../tool.ts';

/** One request sent to Mirakl (or its authentication server, operation `AUTH`). Times in epoch milliseconds. */
export interface UpstreamRecord {
  /** The operation code of the catalogue (`OR11`), or `AUTH`. */
  readonly operation: string;
  readonly method: string;
  /** The HTTP status; absent when no response arrived (network failure, timeout, cancellation). */
  readonly status?: number;
  readonly startedAt: number;
  /** When the response headers arrived, or the request failed. */
  readonly endedAt: number;
}

export type ToolOutcome = 'ok' | 'error' | 'input_required';

/** One finished tool call. */
export interface ToolRecord {
  /** A registered tool name: calls to unknown tools never reach this. */
  readonly tool: string;
  readonly group: ToolGroup;
  readonly outcome: ToolOutcome;
  /** One of our stable error codes (`MB_*`). */
  readonly errorCode: string | null;
  readonly startedAt: number;
  readonly endedAt: number;
  readonly budgetUsed: number;
  readonly budgetLimit: number;
  readonly upstream: readonly UpstreamRecord[];
}

/** Hears of finished tool calls. It must return at once: nothing it does may delay or change a tool result. */
export interface TelemetryObserver {
  toolCall(record: ToolRecord): void;
}

/** Carried by a `ToolContext` while its call is observed: the upstream client reports each request to it. */
export interface UpstreamRecorder {
  upstream(record: UpstreamRecord): void;
}

/**
 * A host's telemetry. `scope()` is taken once per unit of work that may end before the export does (a Worker request);
 * `done()` returns the export still to be waited for, if the host must wait for it (`waitUntil`).
 */
export interface TelemetrySource {
  scope(): { readonly observer: TelemetryObserver; done(): Promise<void> | undefined };
}
