// SPDX-License-Identifier: Apache-2.0
// Workers plan presets (P3-03, ADR-0020). One tool call is one Worker invocation, and a plan limits what one invocation
// may do. The preset picks per-call limits so that the heaviest call it allows still fits, using the platform's
// published limits (docs/RESEARCH.md, "Cloudflare Workers limits") and the D1 cost measured under workerd
// (test/plans.test.ts; the numbers below are asserted there, so a change to the hot path fails a test, not a customer).
import { DEFAULT_LIMITS, HARD_LIMITS, type TelemetrySignal } from '@mirakl-bridge/core';

export type PlanName = 'free' | 'paid';

/** Published per-invocation limits of a plan (RESEARCH.md has the sources). */
export interface PlanPlatformLimits {
  /** Queries to D1 in one invocation (D1 "Limits": 50 on Free, 1,000 on Paid). A batch counts as one query. */
  readonly d1Queries: number;
  /** Subrequests (fetch and platform services) in one invocation (Workers "Limits": 50 on Free, 10,000 on Paid). */
  readonly subrequests: number;
  /** CPU time in one invocation, milliseconds (10 on Free; 30,000 default on Paid). */
  readonly cpuMs: number;
}

/**
 * D1 queries of one tool call, measured with `meteredD1` against the real storage under workerd:
 * a call that makes no upstream request costs `fixed` (token and workspace access in one query, the per-user and
 * per-device window hits, the audit row); every upstream request adds `perRequest` (backoff read, lease batch and
 * count, two window hits, release). A 429 adds one more (the credential pause), so the worst case is `perRequest + 1`.
 */
export const D1_COST = Object.freeze({
  fixed: 5,
  perRequest: 6,
  perRequestWorst: 7,
  /** The first call of a token in a minute also records the token's use and writes more rows. */
  firstCallExtra: 2,
  /**
   * What a quota on the caller's grant adds to one call (ADR-0028): the check-and-charge statement. The settlement
   * travels in the audit row's batch. Counted in every derivation: quotas are data, so any deployment may set one.
   */
  quotaExtra: 1,
  /**
   * What the write path adds to one call, when writes are on (ADR-0024; the tools that run it only exist then). The
   * writes themselves and their reads are upstream requests and cost `perRequest` each. Counted per D1 statement or
   * batch: the first round is allowance 1 + propose 2 = 3; the panel's second round is the runner's lookup 1 + claim
   * (read, batch) 2 + outcome (read, batch) 2 = 5; the client's second round adds the decision (read, batch) 2 and a
   * lookup 1 = 8, the worst. The per-person limits and the audit row of a tool call are in `fixed` already.
   */
  writeExtra: 8,
});

export interface PlanPreset {
  readonly name: PlanName;
  readonly label: string;
  readonly platform: PlanPlatformLimits;
  /** Default `callBudget` when `MB_CALL_BUDGET` is not set. */
  readonly callBudget: number;
  /** `MB_CALL_BUDGET` may tighten this, never exceed it. */
  readonly maxCallBudget: number;
  /** Most upstream requests a write tool may declare on this plan (see `derivedWriteCostCeiling`). */
  readonly writeCostCeiling: number;
  /** See `derivedSpareSubrequests`, for `maxCallBudget` and `writeCostCeiling`. */
  readonly spareSubrequests: number;
  /**
   * Most Cache API calls one tool call may make (ADR-0025) with telemetry off. Each is a subrequest, drawn from
   * `spareSubrequests`; with telemetry on, see `optionalShares`.
   */
  readonly sharedCacheCalls: number;
  /** Default and ceiling of the upstream response cap, bytes. */
  readonly responseBytes: number;
  readonly maxResponseBytes: number;
}

/**
 * What one tool call costs whatever it asks: the fixed queries, the first call of a token and a quota on the grant. The
 * one place these are added up: every derivation below starts from it.
 */
export const CALL_BASE: number = D1_COST.fixed + D1_COST.firstCallExtra + D1_COST.quotaExtra;

/**
 * The largest budget one invocation can pay for. Per upstream request: its D1 queries (worst case) plus the fetch
 * itself, counted together because the platform pages disagree on whether platform-service calls share the 50 of
 * Free, and the conservative reading costs one tool of cost 6 at most.
 */
export function derivedCallBudget(platform: PlanPlatformLimits): number {
  const perRequest = D1_COST.perRequestWorst + 1;
  const byD1 = Math.floor((platform.d1Queries - CALL_BASE) / D1_COST.perRequestWorst);
  const bySubrequests = Math.floor((platform.subrequests - CALL_BASE) / perRequest);
  return Math.max(1, Math.min(byD1, bySubrequests));
}

/**
 * The most upstream requests a WRITE tool may cost on a plan (ADR-0024): the same worst case as `derivedCallBudget`
 * (every request answered 429) plus the `writeExtra` queries of the write path, with D1 queries and fetches counted
 * together. On Free it is 4, one below the read budget: a write tool that could cost more is hidden, and `whoami`
 * names it. Never above the plan's own call budget.
 */
export function derivedWriteCostCeiling(platform: PlanPlatformLimits): number {
  const base = CALL_BASE + D1_COST.writeExtra;
  const byD1 = Math.floor((platform.d1Queries - base) / D1_COST.perRequestWorst);
  const bySubrequests = Math.floor((platform.subrequests - base) / (D1_COST.perRequestWorst + 1));
  return Math.max(1, Math.min(byD1, bySubrequests));
}

/**
 * The subrequests the heaviest call of a plan leaves unused (its queries, every request answered 429, and its fetches),
 * a read at the call budget or a write at its cost ceiling, whichever takes more. Optional work that costs subrequests
 * draws from this and from nothing else, so it never hides a tool.
 */
export function derivedSpareSubrequests(
  platform: PlanPlatformLimits,
  callBudget: number,
  writeCostCeiling: number,
): number {
  const perRequest = D1_COST.perRequestWorst + 1;
  const heaviest =
    CALL_BASE + Math.max(callBudget * perRequest, writeCostCeiling * perRequest + D1_COST.writeExtra);
  return Math.max(0, platform.subrequests - heaviest);
}

/** Enough for every cached read a tool makes; a plan with room to spare needs no more. */
const MAX_SHARED_CACHE_CALLS = 20;

const FREE_PLATFORM: PlanPlatformLimits = { d1Queries: 50, subrequests: 50, cpuMs: 10 };
const PAID_PLATFORM: PlanPlatformLimits = { d1Queries: 1_000, subrequests: 10_000, cpuMs: 30_000 };

function preset(plan: Omit<PlanPreset, 'spareSubrequests' | 'sharedCacheCalls'>): PlanPreset {
  const spareSubrequests = derivedSpareSubrequests(plan.platform, plan.maxCallBudget, plan.writeCostCeiling);
  return {
    ...plan,
    spareSubrequests,
    sharedCacheCalls: Math.min(MAX_SHARED_CACHE_CALLS, spareSubrequests),
  };
}

export const PLANS: Readonly<Record<PlanName, PlanPreset>> = Object.freeze({
  free: preset({
    name: 'free',
    label: 'Free',
    platform: FREE_PLATFORM,
    callBudget: derivedCallBudget(FREE_PLATFORM),
    maxCallBudget: derivedCallBudget(FREE_PLATFORM),
    writeCostCeiling: Math.min(derivedWriteCostCeiling(FREE_PLATFORM), derivedCallBudget(FREE_PLATFORM)),
    // 10 ms of CPU per invocation: parsing a response is CPU. 1 MiB of JSON is the most that is sensible here.
    responseBytes: 1_048_576,
    maxResponseBytes: 1_048_576,
  }),
  paid: preset({
    name: 'paid',
    label: 'Paid',
    platform: PAID_PLATFORM,
    // The derived figure is above ADR-0009's own ceiling; the default stays the project default.
    callBudget: DEFAULT_LIMITS.callBudget,
    maxCallBudget: Math.min(derivedCallBudget(PAID_PLATFORM), HARD_LIMITS.callBudget),
    writeCostCeiling: Math.min(derivedWriteCostCeiling(PAID_PLATFORM), HARD_LIMITS.callBudget),
    responseBytes: DEFAULT_LIMITS.maxResponseBytes,
    maxResponseBytes: HARD_LIMITS.maxResponseBytes,
  }),
});

/** Which signals a Worker keeps when its plan cannot pay for all: a log record repeats what the failed span says. */
const SIGNAL_PRIORITY: readonly TelemetrySignal[] = ['traces', 'metrics', 'logs'];

/**
 * How the optional work of one invocation shares `spareSubrequests` (ADR-0029). Telemetry is served first, one export
 * per signal, and leaves out the last signals in the priority when they do not fit; the query cache has what is left.
 */
export function optionalShares(
  plan: Pick<PlanPreset, 'spareSubrequests'>,
  telemetrySignals: readonly TelemetrySignal[] = [],
): { readonly telemetrySignals: readonly TelemetrySignal[]; readonly sharedCacheCalls: number } {
  const signals = SIGNAL_PRIORITY.filter((s) => telemetrySignals.includes(s)).slice(0, plan.spareSubrequests);
  return {
    telemetrySignals: signals,
    sharedCacheCalls: Math.min(MAX_SHARED_CACHE_CALLS, plan.spareSubrequests - signals.length),
  };
}

export function isPlanName(value: string): value is PlanName {
  return value === 'free' || value === 'paid';
}

/**
 * The sentence `whoami` gives next to the tools a plan's budget hides. Fixed text. `explicit` is whether
 * `MB_CALL_BUDGET` was set, which changes what the operator can do about it.
 */
export function budgetReason(plan: PlanPreset, budget: number, explicit: boolean): string {
  if (explicit && budget < plan.maxCallBudget)
    return `MB_CALL_BUDGET sets ${budget} upstream requests per call, below the ${plan.maxCallBudget} the ${plan.label} plan preset allows; raise it up to ${plan.maxCallBudget} to serve more tools`;
  if (explicit) return `MB_CALL_BUDGET sets ${budget}, the most the ${plan.label} plan preset allows`;
  return plan.name === 'free'
    ? `the Free plan preset allows ${budget} upstream requests per call; MB_PLAN=paid on the Workers Paid plan allows more`
    : `the Paid plan preset gives ${budget} upstream requests per call by default; set MB_CALL_BUDGET up to ${plan.maxCallBudget} to serve more tools`;
}
