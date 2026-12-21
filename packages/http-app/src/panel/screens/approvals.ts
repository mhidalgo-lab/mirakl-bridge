// SPDX-License-Identifier: Apache-2.0
// Panel screens: approvals of opt-in writes (ADR-0024). The signed-in person decides on the changes an agent proposed
// in their name. Guards: a session (GET redirects to sign-in with the return path), a CSRF token on POST, and a recent
// sign-in for APPROVING (declining is always safe, so it never asks for one). The session's person must be the person
// the pending write was proposed for: any other id is "not found", whoever owns it, and nothing changes.
import {
  APPROVAL_DECISION_FIELD,
  type ApprovalChangeView,
  type ApprovalState,
  type ApprovalView,
  approvalPages,
  CONFIRM_PREFIX,
  type FlashCode,
  flashFromQuery,
  flashLocation,
} from '@mirakl-bridge/admin-ui';
import { newRequestId } from '@mirakl-bridge/core';
import type { PendingWriteRecord } from '@mirakl-bridge/storage';
import type { Context, Hono } from 'hono';
import { deploymentWrites } from '../../deps.ts';
import type { AppVariables } from '../../mcp.ts';
import { toPendingWrite, writeAuditRow, writeLimits } from '../../writes.ts';
import { htmlResponse, redirectResponse } from '../http.ts';
import type { PanelGuards, PanelKit } from '../middleware.ts';

type App = Hono<{ Variables: AppVariables }>;
type Ctx = Context<{ Variables: AppVariables }>;

const PENDING_ID = /^[0-9a-f]{32}$/;

export function registerApprovalScreens(app: App, kit: PanelKit, g: PanelGuards): void {
  const { deps } = kit;
  const { storage, clock, config } = deps;

  const who = (c: Ctx) => c.get('session');
  const flashOf = (c: Ctx) => flashFromQuery(new URL(c.req.url).searchParams.get('flash'));
  const userView = (c: Ctx) => ({ name: who(c).name, role: who(c).role, csrf: who(c).csrf });
  const back = (path: string, code: FlashCode): Response => redirectResponse(flashLocation(path, code));
  const notFound = (): Response => kit.errorPage(404, 'Not found', 'There is nothing here for you.');
  const writesOff = (): Response =>
    kit.errorPage(
      404,
      'Writes are off',
      'Writes are turned off on this server, so there is nothing to approve.',
    );

  const stateOf = (r: PendingWriteRecord, now: number): ApprovalState =>
    r.status === 'pending' || r.status === 'approved'
      ? r.expiresAt <= now
        ? 'expired'
        : r.status
      : r.status;

  app.get('/account/approvals', g.requireSession, async (c) => {
    if (!deploymentWrites(config)) return writesOff();
    const items = await storage.pendingWrites.listPending(who(c).userId, clock.now());
    return htmlResponse(
      approvalPages.list({
        user: userView(c),
        flash: flashOf(c),
        items: items.map((r) => ({
          id: r.id,
          summary: r.summary,
          tool: r.tool,
          operation: r.operation,
          expiresAt: r.expiresAt,
        })),
      }),
    );
  });

  async function viewOf(r: PendingWriteRecord, now: number): Promise<ApprovalView> {
    const state = stateOf(r, now);
    const core = toPendingWrite(r);
    const remaining = await storage.pendingWrites.remaining(writeLimits(config, r.grantId), now);
    return {
      id: r.id,
      state,
      summary: r.summary,
      tool: r.tool,
      operation: r.operation,
      connection: r.connection,
      changes: core.changes as readonly ApprovalChangeView[],
      notes: r.notes,
      confirmations: core.confirmations,
      createdAt: r.createdAt,
      expiresAt: r.expiresAt,
      ...(r.approvedVia === undefined ? {} : { approvedVia: r.approvedVia }),
      remaining,
      decidable: state === 'pending',
    };
  }

  app.get('/account/approvals/:id', g.requireSession, async (c) => {
    if (!deploymentWrites(config)) return writesOff();
    const id = c.req.param('id');
    // Looked up under the signed-in person: another person's id is as unknown as a made-up one.
    const r = PENDING_ID.test(id)
      ? await storage.pendingWrites.get(id, { userId: who(c).userId })
      : undefined;
    if (r === undefined) return notFound();
    return htmlResponse(
      approvalPages.approval({ user: userView(c), flash: flashOf(c), view: await viewOf(r, clock.now()) }),
    );
  });

  app.post('/account/approvals/:id', g.requireSession, g.requireCsrf, async (c) => {
    if (!deploymentWrites(config)) return writesOff();
    const id = c.req.param('id');
    const s = who(c);
    const r = PENDING_ID.test(id) ? await storage.pendingWrites.get(id, { userId: s.userId }) : undefined;
    if (r === undefined) return notFound();
    const here = `/account/approvals/${id}`;
    const raw = await c.req.parseBody().catch(() => ({}) as Record<string, unknown>);
    const decision = raw[APPROVAL_DECISION_FIELD];
    if (decision !== 'approve' && decision !== 'decline') return back(here, 'invalid');
    const now = clock.now();
    const requestId = newRequestId(deps.random);
    if (stateOf(r, now) !== 'pending') return back(here, 'approval_gone');

    if (decision === 'decline') {
      const result = await storage.pendingWrites.decide(
        id,
        { userId: s.userId },
        'decline',
        'panel',
        now,
        writeLimits(config, r.grantId),
        { audit: writeAuditRow('write.declined', r, r, now, { via: 'panel', requestId }) },
      );
      return back(here, result === 'ok' ? 'approval_declined' : 'approval_gone');
    }

    // Approving moves an allowance and lets a change be sent: the sign-in must be recent (a decline never asks).
    const gate = await g.requireRecentAuth(c, async () => undefined);
    if (gate instanceof Response) return gate;

    // Every extra confirmation of a risky change must be ticked: its own checkbox, never implied.
    const unticked = toPendingWrite(r).confirmations.some((x) => raw[`${CONFIRM_PREFIX}${x.key}`] !== 'yes');
    if (unticked) return back(here, 'approval_unticked');

    const result = await storage.pendingWrites.decide(
      id,
      { userId: s.userId },
      'approve',
      'panel',
      now,
      writeLimits(config, r.grantId),
      { audit: writeAuditRow('write.approved', r, r, now, { via: 'panel', requestId }) },
    );
    return back(
      here,
      result === 'ok'
        ? 'approval_approved'
        : result === 'limit'
          ? 'approval_limit'
          : result === 'writes_off'
            ? 'approval_writes_off'
            : 'approval_gone',
    );
  });
}
