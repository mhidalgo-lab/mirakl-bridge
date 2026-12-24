// SPDX-License-Identifier: Apache-2.0
// The write runner (ADR-0024): the only code that sends a write. One tool call goes plan → propose → (a person
// approves, in the client or on the panel) → plan again → claim → send once → outcome → optional read-back. Every step
// that can refuse does so before anything is sent; an approval is bound to one caller, one fingerprint and one attempt.
import { type InputRequiredResult, inputRequired } from '@modelcontextprotocol/server';
import { freezeContext, type ToolContext } from '../context.ts';
import { ErrorCode, isMbError, MbError } from '../errors.ts';
import { callMirakl } from '../mirakl/client.ts';
import { isWriteOperation } from '../mirakl/operations.ts';
import { shapeResult } from '../output/result.ts';
import type { ToolDefinition, ToolOutput } from '../tool.ts';
import { canonicalRequest, fingerprint } from './fingerprint.ts';
import { approvalMessage, EXPERIMENTAL_LINE } from './render.ts';
import type { PendingWrite, PreviewChange, WriteOutcome, WritePlan, WriteRound } from './types.ts';

/** The key of the approval request in `inputRequests` / `inputResponses`. */
export const APPROVAL_INPUT_KEY = 'approval';
/** Pending write ids: 128 random bits as hex. */
export const PENDING_ID_RE: RegExp = /^[0-9a-f]{32}$/;
const CONFIRMATION_KEY_RE = /^[a-z][a-z0-9_]{0,40}$/;

/**
 * Errors after which Mirakl surely did not apply the change (refused, not reached, or stopped before sending). Any
 * other failure after the request left (timeouts, network errors, 5xx, an unreadable 2xx) is an `unknown` outcome.
 */
const DEFINITE_ERRORS: ReadonlySet<string> = new Set([
  ErrorCode.UpstreamRejected,
  ErrorCode.UpstreamAuth,
  ErrorCode.UpstreamForbidden,
  ErrorCode.NotFound,
  ErrorCode.UpstreamRateLimited,
  ErrorCode.InputInvalid,
  ErrorCode.RoleUnsupported,
  ErrorCode.BudgetExhausted,
  ErrorCode.RateLimited,
]);

const PREVIEW_COLUMNS = ['change', 'before', 'after'] as const;

function previewRows(changes: readonly PreviewChange[]): Record<string, unknown>[] {
  return changes.map((c) => ({
    change: c.label,
    before: c.before === undefined ? '' : c.before,
    after: c.after === undefined ? '' : c.after,
  }));
}

function invalid(message: string, hint: string): MbError {
  return new MbError(ErrorCode.ApprovalInvalid, message, { hint });
}

/** The JSON Schema of the approval form: `approve` plus one boolean per extra confirmation. */
function approvalSchema(plan: WritePlan): {
  type: 'object';
  properties: Record<string, { type: 'boolean'; title: string; default: boolean }>;
  required: string[];
} {
  const properties: Record<string, { type: 'boolean'; title: string; default: boolean }> = {
    approve: { type: 'boolean', title: 'Approve this change', default: false },
  };
  for (const c of plan.confirmations ?? [])
    properties[c.key] = { type: 'boolean', title: c.title, default: false };
  return { type: 'object', properties, required: Object.keys(properties) };
}

/** The person's answer in the client: approved (every box ticked), declined, or no usable answer. */
function clientAnswer(
  responses: Record<string, unknown> | undefined,
  pending: PendingWrite,
): 'approve' | 'decline' | 'none' {
  const r = responses?.[APPROVAL_INPUT_KEY];
  if (r === null || typeof r !== 'object') return 'none';
  const { action, content } = r as { action?: unknown; content?: unknown };
  if (action === 'decline' || action === 'cancel') return 'decline';
  if (action !== 'accept') return 'none';
  if (content === null || typeof content !== 'object') return 'decline';
  const c = content as Record<string, unknown>;
  const keys = ['approve', ...pending.confirmations.map((x) => x.key)];
  return keys.every((k) => c[k] === true) ? 'approve' : 'decline';
}

function checkPlan(def: ToolDefinition, plan: WritePlan): void {
  if (!isWriteOperation(plan.operation))
    throw new Error(`${def.name}: a write plan must use a write operation.`);
  for (const c of plan.confirmations ?? []) {
    if (!CONFIRMATION_KEY_RE.test(c.key) || c.key === 'approve')
      throw new Error(`${def.name}: bad confirmation key "${c.key}".`);
  }
}

/** Runs one call of a write tool. Returns a tool output, or an `input_required` result asking a person. */
export async function runWrite(
  def: ToolDefinition,
  input: Record<string, unknown>,
  callContext: ToolContext,
  round: WriteRound,
): Promise<ToolOutput | InputRequiredResult> {
  // A write is planned, checked and read back on what Mirakl says now, never on a cached answer (ADR-0025).
  const { cacheUse: _cacheUse, ...uncached } = callContext;
  const ctx = freezeContext(uncached);
  const spec = def.write;
  if (spec === undefined) throw new Error(`${def.name} is not a write tool.`);
  const approvals = ctx.writes;
  if (approvals === undefined) {
    throw new MbError(ErrorCode.WritesOff, `Writes are off, so ${def.name} cannot run.`, {
      hint: 'Writes are opt-in (ADR-0024): they need every write switch on for this connection, workspace and grant.',
    });
  }
  const given =
    round.requestState ?? (typeof input['approval_id'] === 'string' ? input['approval_id'] : undefined);
  // Asked in the client only when the policy allows it and the client can show a form; else on the panel.
  const route = approvals.policy === 'client' && round.canElicitForm ? 'client' : 'panel';

  // A later round: settle what the pending write already says before reading anything.
  let known: PendingWrite | undefined;
  if (given !== undefined) {
    if (!PENDING_ID_RE.test(given)) {
      throw invalid(
        'That approval id is not valid; nothing was sent.',
        `Call ${def.name} again without approval_id for a new preview.`,
      );
    }
    known = await approvals.get(given);
    if (known === undefined || known.tool !== def.name) {
      throw invalid(
        'That approval is unknown, expired or not yours; nothing was sent.',
        `Call ${def.name} again without approval_id for a new preview.`,
      );
    }
    if (known.status === 'declined') return declined(ctx, def, known);
    if (known.status === 'executing' || known.status === 'done') {
      throw invalid(
        'That approval was already used; nothing was sent again.',
        `Read the current state, then call ${def.name} again without approval_id if a new change is needed.`,
      );
    }
    if (ctx.clock.now() >= known.expiresAt) {
      throw invalid(
        'That approval expired; nothing was sent.',
        `Call ${def.name} again without approval_id for a new preview.`,
      );
    }
  }

  const plan = await spec.plan(input as never, ctx);
  checkPlan(def, plan);
  if (plan.connection.writes !== true) {
    throw new MbError(
      ErrorCode.WritesOff,
      `Writes are off on connection "${plan.connection.name}"; nothing was sent.`,
      {
        hint: 'Writes are opt-in per connection (ADR-0024): on stdio set MB_WRITES=true (or writes: true on the connection in MB_CONFIG) and MB_WRITES_EXPERIMENTAL=true; on a team server an owner turns them on for the workspace and the grant.',
      },
    );
  }
  const fp = await fingerprint(def.name, plan);

  if (given === undefined) {
    // ---- Propose ----------------------------------------------------------------------------------------------
    if (route === 'panel' && approvals.approvalUrl === undefined) {
      throw new MbError(
        ErrorCode.ApprovalUnavailable,
        `${def.name} needs a person to approve the change, and this client cannot ask (it does not support MCP elicitation).`,
        {
          hint: 'Use a client that supports elicitation, or the team server, whose panel has an approval page. Nothing was sent.',
        },
      );
    }
    const allowance = await approvals.remaining();
    if (allowance.grant === 0 || allowance.deployment === 0) {
      throw new MbError(ErrorCode.WriteLimit, 'The daily write allowance is used up; nothing was sent.', {
        hint: 'Try again tomorrow, or ask an owner to raise MB_WRITE_LIMIT_GRANT or MB_WRITE_LIMIT_DEPLOYMENT.',
        details: { ...allowance },
        localDetails: true,
      });
    }
    const confirmations = plan.confirmations ?? [];
    const notes = plan.notes ?? [];
    const { id, expiresAt } = await approvals.propose(
      {
        tool: def.name,
        connection: plan.connection.name,
        operation: plan.operation.code,
        fingerprint: fp,
        summary: plan.summary,
        changes: plan.changes,
        confirmations,
        notes,
        targets: plan.targets,
        request: canonicalRequest(def.name, plan),
      },
      ctx,
    );
    const message = approvalMessage(
      { summary: plan.summary, changes: plan.changes, notes, expiresAt },
      allowance,
      ctx.clock.now(),
    );
    if (route === 'client') {
      return inputRequired({
        inputRequests: {
          [APPROVAL_INPUT_KEY]: inputRequired.elicit({ message, requestedSchema: approvalSchema(plan) }),
        },
        requestState: id,
      });
    }
    return askOnPanel(def, plan, id, expiresAt, round, ctx);
  }

  // ---- A later round: the same call again, with the pending write's id -------------------------------------------
  let pending = known as PendingWrite;
  if (pending.fingerprint !== fp) {
    throw invalid(
      'The change is not the one that was approved (the arguments or the marketplace state changed); nothing was sent.',
      `Call ${def.name} again without approval_id for a new preview and approval.`,
    );
  }
  // A form answer counts only on the client route: a URL elicitation's "accept" means the page was opened, not approved.
  if (
    route === 'client' &&
    round.requestState !== undefined &&
    round.inputResponses !== undefined &&
    pending.status === 'pending'
  ) {
    const answer = clientAnswer(round.inputResponses, pending);
    if (answer === 'decline') {
      await approvals.decide(pending.id, 'decline', ctx);
      return declined(ctx, def, pending);
    }
    if (answer === 'approve') {
      const r = await approvals.decide(pending.id, 'approve', ctx);
      if (r === 'limit') {
        throw new MbError(ErrorCode.WriteLimit, 'The daily write allowance is used up; nothing was sent.', {
          hint: 'Try again tomorrow, or ask an owner to raise the write limits.',
        });
      }
      if (r === 'writes_off') {
        throw new MbError(
          ErrorCode.WritesOff,
          'Writes were turned off since this change was proposed; nothing was sent.',
          {
            hint: 'An owner turns writes on for the workspace and the grant (ADR-0024).',
          },
        );
      }
    }
    pending = (await approvals.get(pending.id)) ?? pending;
  }
  switch (pending.status) {
    case 'declined':
      return declined(ctx, def, pending);
    case 'executing':
    case 'done':
      throw invalid(
        'That approval was already used; nothing was sent again.',
        `Read the current state, then call ${def.name} again without approval_id if a new change is needed.`,
      );
    case 'pending':
      return askOnPanel(def, plan, pending.id, pending.expiresAt, round, ctx);
    case 'approved':
      return execute(def, plan, pending, fp, ctx);
  }
}

/** Sends the person to the approval page: a URL elicitation when the client can (first time only), else the link. */
function askOnPanel(
  def: ToolDefinition,
  plan: WritePlan,
  id: string,
  expiresAt: number,
  round: WriteRound,
  ctx: ToolContext,
): ToolOutput | InputRequiredResult {
  const url = ctx.writes?.approvalUrl?.(id);
  if (url === undefined) {
    throw new MbError(
      ErrorCode.ApprovalUnavailable,
      'This change is waiting for an approval this client cannot show; nothing was sent.',
      {
        hint: 'Use a client that supports MCP elicitation.',
      },
    );
  }
  if (round.canElicitUrl && round.inputResponses === undefined) {
    return inputRequired({
      inputRequests: {
        [APPROVAL_INPUT_KEY]: inputRequired.elicitUrl({
          message: `${EXPERIMENTAL_LINE} Approve or decline this change on the approval page: ${plan.summary}`,
          url,
        }),
      },
      requestState: id,
    });
  }
  const preview = previewRows(plan.changes);
  const minutes = Math.max(1, Math.round((expiresAt - ctx.clock.now()) / 60_000));
  return shapeResult(ctx, {
    summary: `Approval needed: nothing was sent. ${plan.summary}`,
    notes: [
      EXPERIMENTAL_LINE,
      `Ask the person to open ${url} and approve or decline the change (the link works for ${minutes} more minute(s), once).`,
      `After they approve, call ${def.name} again with the same arguments and approval_id "${id}".`,
    ],
    blocks: [{ source: 'proposed change', rows: preview, columns: PREVIEW_COLUMNS }],
    structured: {
      status: 'approval_required',
      approvalId: id,
      approvalUrl: url,
      expiresAt: new Date(expiresAt).toISOString(),
      operation: plan.operation.code,
      targets: plan.targets,
      items: preview,
    },
    meta: { write: { status: 'approval_required', operation: plan.operation.code } },
  });
}

function declined(ctx: ToolContext, def: ToolDefinition, pending: PendingWrite): ToolOutput {
  return shapeResult(ctx, {
    summary: `Declined: nothing was sent to Mirakl (${def.name}).`,
    notes: [
      'The person declined the change, or did not tick every confirmation. Do not retry unless they ask.',
    ],
    structured: {
      status: 'declined',
      approvalId: pending.id,
      operation: pending.operation,
      targets: pending.targets,
    },
    meta: { write: { status: 'declined', operation: pending.operation } },
  });
}

async function execute(
  def: ToolDefinition,
  plan: WritePlan,
  pending: PendingWrite,
  fp: string,
  ctx: ToolContext,
): Promise<ToolOutput> {
  const spec = def.write;
  const approvals = ctx.writes;
  if (spec === undefined || approvals === undefined) throw new Error('unreachable');
  // Refuse before claiming, so a call without budget does not use up the approval. An OAuth connection may need one
  // more request for a token exchange.
  if (!ctx.budget.canSpend(plan.connection.auth.kind === 'oauth2' ? 2 : 1)) {
    throw new MbError(
      ErrorCode.BudgetExhausted,
      'This call has no upstream request left for the write; nothing was sent.',
      {
        hint: `Call ${def.name} again with the same arguments and approval_id "${pending.id}".`,
      },
    );
  }
  const claim = await approvals.claim(pending.id, fp, ctx);
  if (claim !== 'claimed') {
    throw invalid(
      claim === 'expired'
        ? 'That approval expired; nothing was sent.'
        : claim === 'mismatch'
          ? 'The change is not the one that was approved; nothing was sent.'
          : 'That approval cannot be used (not approved, or already used); nothing was sent.',
      `Call ${def.name} again without approval_id for a new preview.`,
    );
  }
  let response: unknown;
  let outcome: WriteOutcome;
  let failure: unknown;
  try {
    response = (await callMirakl(ctx, plan.connection, plan.operation, plan.request)).data;
    outcome = 'ok';
  } catch (error) {
    failure = error;
    outcome = isMbError(error) && DEFINITE_ERRORS.has(error.code) ? 'error' : 'unknown';
  }
  const errorCode = failure === undefined ? null : isMbError(failure) ? failure.code : ErrorCode.Internal;
  try {
    await approvals.finish(pending.id, outcome, errorCode, ctx);
  } catch (error) {
    ctx.logger.error('write outcome not recorded', { approvalId: pending.id, outcome, error });
  }
  if (outcome === 'error') throw failure;
  if (outcome === 'unknown') {
    throw new MbError(
      ErrorCode.WriteOutcomeUnknown,
      `The ${plan.operation.code} request was sent but no clear answer came back: the change may or may not be applied.`,
      {
        hint: 'Read the current state (for example with get_order) before doing anything else. Do not send it again blindly: the approval is used up.',
        details: { approvalId: pending.id, cause: errorCode },
        localDetails: true,
      },
    );
  }
  const notes = [EXPERIMENTAL_LINE];
  let after: readonly PreviewChange[] | undefined;
  if (spec.readBack !== undefined) {
    if (ctx.budget.canSpend(spec.readBackCost ?? 1)) {
      try {
        after = await spec.readBack(plan, response, ctx);
      } catch (error) {
        notes.push('The state could not be read back after the write; check it with a read tool.');
        ctx.logger.info('write read-back failed', { approvalId: pending.id, error });
      }
    } else {
      notes.push('No request was left to read the state back; check it with a read tool.');
    }
  }
  // The write is applied: a failure from here on must not read as "nothing changed".
  try {
    const applied = previewRows(plan.changes);
    const readBack = after === undefined ? undefined : previewRows(after);
    const extra = spec.result?.(plan, response);
    notes.push(...(extra?.notes ?? []));
    return shapeResult(ctx, {
      summary: `Done: ${plan.summary}`,
      notes,
      blocks: [
        { source: 'applied change', rows: applied, columns: PREVIEW_COLUMNS },
        ...(readBack === undefined
          ? []
          : [{ source: 'state after the write', rows: readBack, columns: PREVIEW_COLUMNS }]),
      ],
      structured: {
        status: 'done',
        approvalId: pending.id,
        operation: plan.operation.code,
        targets: plan.targets,
        items: applied,
        ...(readBack === undefined ? {} : { readBack }),
        ...(extra?.data ?? {}),
      },
      meta: { write: { status: 'done', operation: plan.operation.code } },
    });
  } catch (error) {
    ctx.logger.error('write result not shaped', { approvalId: pending.id, error });
    return shapeResult(ctx, {
      summary: `Done: ${plan.summary}`,
      notes: [
        EXPERIMENTAL_LINE,
        'The change was sent and accepted, but its result could not be shown; check it with a read tool.',
      ],
      blocks: [],
      structured: {
        status: 'done',
        approvalId: pending.id,
        operation: plan.operation.code,
        targets: plan.targets,
      },
      meta: { write: { status: 'done', operation: plan.operation.code } },
    });
  }
}
