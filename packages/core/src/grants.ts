// SPDX-License-Identifier: Apache-2.0
// What a caller's tool list means for composite tools (P6-17): which parts of a composite will be skipped because
// the caller does not hold the tools it reads, and which tools the per-call budget hides. Pure functions over tool
// definitions: no request data.
import type { Role } from './mirakl/connection.ts';
import type { ToolDefinition } from './tool.ts';

/** A composite tool and the tools it reads, as the server hands them to `whoami`. */
export interface CompositeGrant {
  readonly tool: string;
  readonly reads: readonly string[];
  /** Roles of the tools it reads, when known: a read-through tool the connection's role cannot use is no gap. */
  readonly readRoles?: Readonly<Record<string, readonly Role[]>>;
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
  /** What to do to be served more tools, in the host's words (`whoami` names it in a gap note). Fixed text. */
  readonly toolsAdvice?: string;
}

export interface CompositeGap {
  readonly tool: string;
  /** Tools the composite reads that the caller does not hold: its parts for them are skipped. */
  readonly missing: readonly string[];
}

export const NO_GRANTS: ToolGrants = Object.freeze({ composites: [], hiddenByBudget: [] });

/** The composites among `served` (tools with `reads`); `catalogue` supplies the roles of the tools they read. */
export function compositesOf(
  served: readonly ToolDefinition[],
  catalogue: readonly ToolDefinition[] = [],
): CompositeGrant[] {
  const roles = new Map(catalogue.map((t) => [t.name, t.roles] as const));
  return served
    .filter((t) => t.reads !== undefined && t.reads.length > 0)
    .map((t) => {
      const reads = [...(t.reads ?? [])];
      const readRoles = Object.fromEntries(
        reads.flatMap((r) => {
          const known = roles.get(r);
          return known === undefined ? [] : [[r, known] as const];
        }),
      );
      return { tool: t.name, reads, readRoles };
    });
}

/**
 * Composites the caller holds whose read-through tools it does not all hold. With `role` (the connection in use), a
 * tool that role cannot use at all is not a gap: the composite skips that part because of the role, not a grant.
 */
export function compositeGaps(
  composites: readonly CompositeGrant[],
  granted: readonly string[],
  role?: Role,
): CompositeGap[] {
  const held = new Set(granted);
  return composites
    .filter((c) => held.has(c.tool))
    .map((c) => ({
      tool: c.tool,
      missing: c.reads
        .filter((r) => !held.has(r))
        .filter((r) => role === undefined || (c.readRoles?.[r]?.includes(role) ?? true))
        .sort(),
    }))
    .filter((g) => g.missing.length > 0);
}

/**
 * The tool cost ceiling and budget text of a host. An OAuth2 connection may have to exchange its token first, and the
 * exchange spends one request of the call budget without being part of any tool's declared cost (ADR-0009): one
 * request is kept back so that every tool offered can finish even when the token cache is cold. `hostReason` is the
 * host's own text (a plan preset), kept in front.
 */
export function budgetCeiling(
  callBudget: number,
  oauth: boolean,
  hostReason?: string,
): { readonly maxCost: number; readonly budgetReason?: string } {
  const maxCost = Math.max(0, callBudget - (oauth ? 1 : 0));
  const reason = oauth
    ? [
        hostReason,
        `one request of every call is kept for the OAuth token exchange, so tools may cost at most ${maxCost}`,
      ]
        .filter((r) => r !== undefined)
        .join('; ')
    : hostReason;
  return reason === undefined ? { maxCost } : { maxCost, budgetReason: reason };
}
