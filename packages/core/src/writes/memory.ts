// SPDX-License-Identifier: Apache-2.0
// In-memory write approvals (ADR-0024) for one caller: stdio (one person, one process) and tests. Pending writes live
// for 10 minutes and are forgotten 24 hours after they end; approved writes are counted against one allowance per
// rolling day. Audit events go to the logger (stderr on stdio): names, ids and counts, never values.
import type { Clock, Random, ToolContext } from '../context.ts';
import { ErrorCode, MbError } from '../errors.ts';
import type { Logger } from '../logger.ts';
import type {
  ApprovalRoute,
  ClaimResult,
  DecideResult,
  PendingWrite,
  Proposal,
  WriteAllowance,
  WriteApprovals,
  WriteOutcome,
} from './types.ts';

export const PENDING_TTL_MS: number = 10 * 60_000;
export const ENDED_RETENTION_MS: number = 24 * 60 * 60_000;
const DAY_MS = 24 * 60 * 60_000;
const MAX_PENDING = 100;
/** Proposals waiting for an answer at once (ADR-0024): bounds approval prompts an agent can raise. */
export const MAX_OPEN_PROPOSALS: number = 5;
export const DEFAULT_WRITE_LIMIT: number = 20;
export const DEFAULT_PRICE_CHANGE_PCT: number = 20;

export interface MemoryApprovalsOptions {
  readonly clock: Clock;
  readonly random: Random;
  readonly logger: Logger;
  /** Approved writes per rolling day. Default 20. */
  readonly dailyLimit?: number;
  /** Default `client` (stdio has no panel). */
  readonly policy?: ApprovalRoute;
  /** An approval page (tests of the panel route). */
  readonly approvalUrl?: (id: string) => string;
  /** `MB_WRITE_PRICE_CHANGE_PCT`. Default 20. */
  readonly priceChangePct?: number;
  /** `MB_WRITE_CARRIER_DOMAINS`. Default: none, any domain. */
  readonly carrierDomains?: readonly string[];
}

type Stored = PendingWrite & { readonly endedAt?: number };

export class MemoryWriteApprovals implements WriteApprovals {
  readonly policy: ApprovalRoute;
  readonly approvalUrl?: (id: string) => string;
  readonly priceChangePct: number;
  readonly carrierDomains: readonly string[];
  readonly #o: MemoryApprovalsOptions;
  readonly #pending = new Map<string, Stored>();
  readonly #charged: number[] = [];

  constructor(options: MemoryApprovalsOptions) {
    this.#o = options;
    this.policy = options.policy ?? 'client';
    this.priceChangePct = options.priceChangePct ?? DEFAULT_PRICE_CHANGE_PCT;
    this.carrierDomains = options.carrierDomains ?? [];
    if (options.approvalUrl !== undefined) this.approvalUrl = options.approvalUrl;
  }

  get #limit(): number {
    return this.#o.dailyLimit ?? DEFAULT_WRITE_LIMIT;
  }

  #prune(now: number): void {
    while (this.#charged.length > 0 && (this.#charged[0] ?? 0) <= now - DAY_MS) this.#charged.shift();
    for (const [id, p] of this.#pending) {
      const ended = p.endedAt ?? (p.status === 'pending' || p.status === 'approved' ? undefined : now);
      if (
        (ended !== undefined && ended <= now - ENDED_RETENTION_MS) ||
        p.expiresAt <= now - ENDED_RETENTION_MS
      )
        this.#pending.delete(id);
    }
  }

  #audit(
    event: string,
    p: Pick<PendingWrite, 'id' | 'tool' | 'operation'>,
    extra: Record<string, unknown> = {},
  ): void {
    this.#o.logger.info(event, { approvalId: p.id, tool: p.tool, operation: p.operation, ...extra });
  }

  async propose(p: Proposal, _ctx: ToolContext): Promise<{ id: string; expiresAt: number }> {
    const now = this.#o.clock.now();
    this.#prune(now);
    const open = [...this.#pending.values()].filter(
      (r) => r.status === 'pending' && r.expiresAt > now,
    ).length;
    if (open >= MAX_OPEN_PROPOSALS) {
      throw new MbError(
        ErrorCode.WriteLimit,
        `${MAX_OPEN_PROPOSALS} changes are already waiting for an answer; nothing was proposed.`,
        { hint: 'Answer or let the waiting approvals expire (10 minutes) before proposing more.' },
      );
    }
    if (this.#pending.size >= MAX_PENDING) {
      // Stay bounded by dropping the oldest record that has ended (never one that is live).
      const ended = [...this.#pending.values()].find(
        (r) =>
          r.status === 'done' || r.status === 'declined' || (r.status === 'pending' && r.expiresAt <= now),
      );
      if (ended === undefined) {
        throw new MbError(ErrorCode.WriteLimit, 'Too many writes are in progress; nothing was proposed.', {
          hint: 'Try again in a few minutes.',
        });
      }
      this.#pending.delete(ended.id);
    }
    const id = Array.from(this.#o.random.bytes(16), (b) => b.toString(16).padStart(2, '0')).join('');
    const record: Stored = {
      id,
      tool: p.tool,
      connection: p.connection,
      fingerprint: p.fingerprint,
      summary: p.summary,
      changes: p.changes,
      confirmations: p.confirmations,
      notes: p.notes,
      targets: p.targets,
      operation: p.operation,
      status: 'pending',
      createdAt: now,
      expiresAt: now + PENDING_TTL_MS,
    };
    this.#pending.set(id, record);
    this.#audit('write.proposed', record, { targets: p.targets.length });
    return { id, expiresAt: record.expiresAt };
  }

  async get(id: string): Promise<PendingWrite | undefined> {
    const p = this.#pending.get(id);
    if (p === undefined) return undefined;
    const { endedAt: _e, ...view } = p;
    return view;
  }

  #approve(id: string, via: ApprovalRoute): DecideResult {
    const now = this.#o.clock.now();
    this.#prune(now);
    const p = this.#pending.get(id);
    if (p === undefined || p.status !== 'pending' || p.expiresAt <= now) return 'not_pending';
    if (this.#charged.length >= this.#limit) return 'limit';
    this.#charged.push(now);
    this.#pending.set(id, { ...p, status: 'approved', approvedVia: via });
    this.#audit('write.approved', p, { via });
    return 'ok';
  }

  async decide(id: string, decision: 'approve' | 'decline', _ctx: ToolContext): Promise<DecideResult> {
    if (decision === 'approve') {
      if (this.policy !== 'client') return 'policy';
      return this.#approve(id, 'client');
    }
    const p = this.#pending.get(id);
    if (p === undefined || p.status !== 'pending') return 'not_pending';
    this.#pending.set(id, { ...p, status: 'declined', endedAt: this.#o.clock.now() });
    this.#audit('write.declined', p, { via: 'client' });
    return 'ok';
  }

  /** The panel's approval (tests): what a team server's approval page does. */
  approveOnPanel(id: string): DecideResult {
    return this.#approve(id, 'panel');
  }

  /** The panel's refusal (tests). */
  declineOnPanel(id: string): DecideResult {
    const p = this.#pending.get(id);
    if (p === undefined || p.status !== 'pending') return 'not_pending';
    this.#pending.set(id, { ...p, status: 'declined', endedAt: this.#o.clock.now() });
    this.#audit('write.declined', p, { via: 'panel' });
    return 'ok';
  }

  async claim(id: string, fingerprint: string, _ctx: ToolContext): Promise<ClaimResult> {
    const now = this.#o.clock.now();
    const p = this.#pending.get(id);
    if (p === undefined || p.status !== 'approved') return 'not_approved';
    if (p.expiresAt <= now) return 'expired';
    if (p.fingerprint !== fingerprint) return 'mismatch';
    // Intent is recorded before the claim takes effect: no record, no request.
    this.#audit('write.intent', p);
    this.#pending.set(id, { ...p, status: 'executing' });
    return 'claimed';
  }

  async finish(
    id: string,
    outcome: WriteOutcome,
    errorCode: string | null,
    _ctx: ToolContext,
  ): Promise<void> {
    const p = this.#pending.get(id);
    if (p === undefined) return;
    this.#pending.set(id, { ...p, status: 'done', outcome, endedAt: this.#o.clock.now() });
    this.#audit('write.outcome', p, { outcome, errorCode });
  }

  async remaining(): Promise<WriteAllowance> {
    this.#prune(this.#o.clock.now());
    return { grant: Math.max(0, this.#limit - this.#charged.length) };
  }
}
