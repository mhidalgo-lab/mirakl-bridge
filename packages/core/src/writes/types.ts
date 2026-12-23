// SPDX-License-Identifier: Apache-2.0
// Types of the write pipeline (ADR-0024): what a write tool plans, what a host stores while a person decides, and the
// port through which the runner asks the host to propose, approve, claim and finish one write.
import type { ToolContext } from '../context.ts';
import type { CallInput } from '../mirakl/client.ts';
import type { Connection } from '../mirakl/connection.ts';
import type { Operation } from '../mirakl/operations.ts';

/** A value shown in a preview. Strings may come from the marketplace: renderers quote and clean them. */
export type PreviewValue = string | number | boolean | null;

/** One line of a preview: our label, and the value before and after the change (absent: not applicable). */
export interface PreviewChange {
  /** Our words, e.g. "Line 1 (SKU HL-LAMP-01)". Never upstream text. */
  readonly label: string;
  readonly before?: PreviewValue;
  readonly after?: PreviewValue;
  /**
   * The `after` value is text a person must read exactly (a message reply): shown whole, line breaks kept, instead of
   * quoted and cut.
   */
  readonly verbatim?: boolean;
}

/** An extra confirmation a risky change needs (a large price change, a quantity going to zero). Our words only. */
export interface WriteConfirmation {
  /** Elicitation field name: lowercase letters, digits and `_`. */
  readonly key: string;
  /** What the person confirms, e.g. "Confirm the price of offer 2001 drops by 45 %". */
  readonly title: string;
}

/** What a write tool's `plan` returns: the exact request and how to show it. Planning never writes. */
export interface WritePlan {
  readonly connection: Connection;
  /** A write operation (ADR-0024), never a GET. */
  readonly operation: Operation;
  /** Path, query and body, exactly as they will be sent. */
  readonly request: CallInput;
  /** One line, our words; caller-given ids are fine, upstream text is not. */
  readonly summary: string;
  readonly changes: readonly PreviewChange[];
  readonly confirmations?: readonly WriteConfirmation[];
  /** Our words, shown under the preview (what Mirakl does with the change, what is not covered). */
  readonly notes?: readonly string[];
  /** Ids of what the write targets (order id, thread id, offer ids), for audit rows and the panel. Ours or caller-given. */
  readonly targets: readonly string[];
  /** Opaque data for `readBack`/`result` (e.g. offer ids). Not part of the fingerprint. */
  readonly context?: Readonly<Record<string, unknown>>;
}

/** What the runner reports after sending. */
export type WriteOutcome = 'ok' | 'error' | 'unknown';

/** A write tool's hooks. The runner owns approval, limits, audit and sending. */
export interface WriteSpec<I = unknown> {
  /** Validates, reads the current state and builds the exact request and preview. Must not write. */
  readonly plan: (input: I, ctx: ToolContext) => Promise<WritePlan>;
  /** Most upstream requests `plan` makes (reads). With 1 for the write and `readBackCost`, the tool's `cost`. */
  readonly planCost: number;
  /** Optional read after a successful write: the state now, as preview lines. */
  readonly readBack?: (
    plan: WritePlan,
    response: unknown,
    ctx: ToolContext,
  ) => Promise<readonly PreviewChange[]>;
  readonly readBackCost?: number;
  /** Optional facts from Mirakl's answer, in our words (e.g. the OF24 import id). */
  readonly result?: (
    plan: WritePlan,
    response: unknown,
  ) => { notes?: readonly string[]; data?: Record<string, unknown> };
  /** Until P7-09 verifies the write on a writable instance (ADR-0024). The registry requires it while it applies. */
  readonly experimental: true;
}

/** How a person approves: in the client (MCP elicitation) or on the team server's panel page. */
export type ApprovalRoute = 'client' | 'panel';

export type PendingStatus = 'pending' | 'approved' | 'declined' | 'executing' | 'done';

/** What a host stores between the proposal and the outcome. Request data stays with the host. */
export interface PendingWrite {
  readonly id: string;
  readonly tool: string;
  readonly connection: string;
  readonly fingerprint: string;
  readonly summary: string;
  readonly changes: readonly PreviewChange[];
  readonly confirmations: readonly WriteConfirmation[];
  readonly notes: readonly string[];
  readonly targets: readonly string[];
  readonly operation: string;
  readonly status: PendingStatus;
  readonly createdAt: number;
  readonly expiresAt: number;
  readonly approvedVia?: ApprovalRoute;
  readonly outcome?: WriteOutcome;
}

export interface Proposal {
  readonly tool: string;
  readonly connection: string;
  readonly operation: string;
  readonly fingerprint: string;
  readonly summary: string;
  readonly changes: readonly PreviewChange[];
  readonly confirmations: readonly WriteConfirmation[];
  readonly notes: readonly string[];
  readonly targets: readonly string[];
  /** The canonical request, kept by the host so the panel can show it and audit can name it; never re-sent from here. */
  readonly request: unknown;
}

/** Remaining approved writes today. `undefined`: no such limit. */
export interface WriteAllowance {
  readonly grant?: number;
  readonly deployment?: number;
}

/** `writes_off`: a switch was turned off after the change was proposed; nothing approved or charged. */
export type DecideResult = 'ok' | 'not_pending' | 'limit' | 'policy' | 'writes_off';
export type ClaimResult = 'claimed' | 'not_approved' | 'mismatch' | 'expired';

/**
 * The host's side of the pipeline, bound to one caller (person, token, workspace; on stdio, the process). Every method
 * acts only on pending writes this caller proposed: another caller's id reads as unknown.
 */
export interface WriteApprovals {
  /** `panel`: approvals only on the panel page; `client`: elicitation when the client can, the panel otherwise. */
  readonly policy: ApprovalRoute;
  /**
   * `update_offers` flags a price change above this percentage for its own confirmation (`MB_WRITE_PRICE_CHANGE_PCT`,
   * default 20).
   */
  readonly priceChangePct?: number;
  /** `MB_WRITE_CARRIER_DOMAINS` (ADR-0036); absent or empty: a tracking page may be on any domain. */
  readonly carrierDomains?: readonly string[];
  /** The approval page of a pending write (team server); absent: no panel (stdio). */
  approvalUrl?(id: string): string;
  /** Stores a pending write (nothing charged, nothing sent). Writes the `write.proposed` audit row. */
  propose(p: Proposal, ctx: ToolContext): Promise<{ readonly id: string; readonly expiresAt: number }>;
  /** This caller's pending write, or undefined (unknown, expired and purged, or someone else's). */
  get(id: string): Promise<PendingWrite | undefined>;
  /**
   * A decision made in the client (elicitation): `approve` charges the allowance (`limit` when used up), `decline`
   * ends the pending write. `policy` when the workspace accepts panel approvals only.
   */
  decide(id: string, decision: 'approve' | 'decline', ctx: ToolContext): Promise<DecideResult>;
  /**
   * Claims an approved write for sending: approved → executing in one guarded step, with the `write.intent` audit row
   * written in the same step (no row, no claim). `mismatch` when the fingerprint is not the approved one.
   */
  claim(id: string, fingerprint: string, ctx: ToolContext): Promise<ClaimResult>;
  /** Records the outcome (`write.outcome` row); the pending write is done whatever happened. */
  finish(id: string, outcome: WriteOutcome, errorCode: string | null, ctx: ToolContext): Promise<void>;
  /** The remaining allowance, for previews and `whoami`. */
  remaining(): Promise<WriteAllowance>;
}

/** What the MCP layer knows about the current request, for choosing how to ask (server.ts fills it). */
export interface WriteRound {
  /** The client can show a form elicitation for this request. */
  readonly canElicitForm: boolean;
  /** The client can open a URL elicitation for this request. */
  readonly canElicitUrl: boolean;
  /** The pending write id echoed back by the client (multi-round-trip `requestState`), unverified. */
  readonly requestState?: string;
  /** Responses to the input requests of the previous round, unverified. */
  readonly inputResponses?: Record<string, unknown>;
}
