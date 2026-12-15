// SPDX-License-Identifier: Apache-2.0
// What a caller's tool list means for composite tools (P6-17): which parts of a composite will be skipped because
// the caller does not hold the tools it reads, and which tools the per-call budget hides. Pure functions over tool
// definitions: no request data.
import type { ToolDefinition } from './tool.ts';

/** A composite tool and the tools it reads, as the server hands them to `whoami`. */
export interface CompositeGrant {
  readonly tool: string;
  readonly reads: readonly string[];
}

/** The caller's grant view, built by the host from the tools it serves (ToolContext.grants). */
export interface ToolGrants {
  readonly composites: readonly CompositeGrant[];
  /** Tools the call budget hides (declared cost above it), sorted. */
  readonly hiddenByBudget: readonly string[];
  /**
   * Why the budget is what it is, when the host sets it for a reason `whoami` should name (a Worker plan preset, for
   * example "the Free plan preset allows 5 upstream requests per call"). Fixed text of the host, never request data.
   */
  readonly budgetReason?: string;
}

export interface CompositeGap {
  readonly tool: string;
  /** Tools the composite reads that the caller does not hold: its parts for them are skipped. */
  readonly missing: readonly string[];
}

export const NO_GRANTS: ToolGrants = Object.freeze({ composites: [], hiddenByBudget: [] });

/** The composites among `served` (tools with `reads`). */
export function compositesOf(served: readonly ToolDefinition[]): CompositeGrant[] {
  return served
    .filter((t) => t.reads !== undefined && t.reads.length > 0)
    .map((t) => ({ tool: t.name, reads: [...(t.reads ?? [])] }));
}

/** Composites the caller holds whose read-through tools it does not all hold. */
export function compositeGaps(
  composites: readonly CompositeGrant[],
  granted: readonly string[],
): CompositeGap[] {
  const held = new Set(granted);
  return composites
    .filter((c) => held.has(c.tool))
    .map((c) => ({ tool: c.tool, missing: c.reads.filter((r) => !held.has(r)).sort() }))
    .filter((g) => g.missing.length > 0);
}
