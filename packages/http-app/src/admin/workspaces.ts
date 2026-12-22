// SPDX-License-Identifier: Apache-2.0
// /workspaces and /grants. Open to admins: they decide who may use which connection, not which connections exist. The
// operations are shared with the panel (ADR-0022): one role check, one validation and one audit row whoever asks.
import { callMirakl, operations } from '@mirakl-bridge/core';
import type { GrantRecord, WorkspaceRecord } from '@mirakl-bridge/storage';
import type { z } from 'zod';
import { toolContext } from '../services.ts';
import { defined, listBody, pageRequest, type Router } from './api.ts';
import { connectionFor, open } from './credentials.ts';
import { invalid, notFound } from './errors.ts';
import type { OpContext } from './ops.ts';
import {
  GrantCreate,
  GrantPatch,
  GrantQuery,
  PageQuery,
  type PanelWorkspaceCreate,
  WorkspaceCreate,
  WorkspacePatch,
} from './schemas.ts';
import { workspaceUsage } from './usage.ts';

const SWITCHES = 'turn on customer data or accounting documents';
const WRITE_SWITCHES = 'turn on writes (experimental), or let a client approve its own writes';

export type WorkspaceCreateInput = z.output<typeof PanelWorkspaceCreate>;

/** Creates a workspace. Turning a data switch on needs an owner (ADR-0018). */
export async function createWorkspace(q: OpContext, body: WorkspaceCreateInput): Promise<WorkspaceRecord> {
  const { storage, config } = q.deps;
  if (body.customerData || body.accounting) q.requireOwner(SWITCHES);
  if (body.writes || body.writesExperimental || body.approvalPolicy === 'client')
    q.requireOwner(WRITE_SWITCHES);
  if ((await storage.instances.get(body.instanceId)) === undefined)
    throw invalid('instanceId', 'no instance has that id');
  let role: 'operator' | 'seller';
  if (body.mode === 'pass-through') {
    if (!config.passThrough)
      throw invalid(
        'mode',
        'pass-through workspaces are off on this server',
        'The server owner turns them on with MB_PASS_THROUGH=true.',
      );
    if (body.credentialId !== undefined)
      throw invalid('credentialId', 'a pass-through workspace has no stored credential');
    if (body.role === undefined) throw invalid('role', 'is required for a pass-through workspace');
    role = body.role;
  } else if (body.mode === 'personal') {
    if (body.credentialId !== undefined)
      throw invalid('credentialId', 'a personal workspace has no stored credential');
    if (body.role === undefined) throw invalid('role', 'is required for a personal workspace');
    role = body.role;
  } else {
    if (body.credentialId === undefined) throw invalid('credentialId', 'is required for a stored workspace');
    const credential = await storage.credentials.get(body.credentialId);
    // A personal key belongs to one person and is never shared through a stored workspace.
    if (credential === undefined || credential.userId !== undefined)
      throw invalid('credentialId', 'no credential has that id');
    if (credential.instanceId !== body.instanceId)
      throw invalid('credentialId', 'the credential belongs to another instance');
    if (body.role !== undefined && body.role !== credential.role)
      throw invalid('role', 'must match the credential role (leave it out for a stored workspace)');
    role = credential.role;
  }
  return storage.workspaces.create(
    {
      slug: body.slug,
      name: body.name,
      mode: body.mode,
      instanceId: body.instanceId,
      ...(body.credentialId === undefined ? {} : { credentialId: body.credentialId }),
      role,
      groups: body.groups,
      customerData: body.customerData,
      accounting: body.accounting,
      writes: body.writes,
      writesExperimental: body.writesExperimental,
      approvalPolicy: body.approvalPolicy,
      ...(body.locale === undefined ? {} : { locale: body.locale }),
      ...(body.quotas === undefined ? {} : { quotas: defined(body.quotas) }),
    },
    q.now,
    { audit: q.audit() },
  );
}

/** The body changes quotas and nothing else: any other change keeps the ordinary audit name, so that nobody misses it. */
const onlyQuotas = (body: { readonly quotas?: object | undefined }): boolean =>
  Object.keys(defined(body)).length === 1 &&
  body.quotas !== undefined &&
  Object.keys(defined(body.quotas)).length > 0;

/** Edits a workspace. Turning a data switch on needs an owner; turning one off does not. */
export async function updateWorkspace(
  q: OpContext,
  id: string,
  body: z.output<typeof WorkspacePatch>,
): Promise<WorkspaceRecord> {
  const { storage } = q.deps;
  const current = await storage.workspaces.get(id);
  if (current === undefined) throw notFound('workspace');
  if (
    (body.customerData === true && !current.customerData) ||
    (body.accounting === true && !current.accounting)
  )
    q.requireOwner(SWITCHES);
  // Turning a write switch on, or letting the client approve its own writes, is owner-only; turning one off is not.
  const writeChange =
    (body.writes !== undefined && body.writes !== current.writes) ||
    (body.writesExperimental !== undefined && body.writesExperimental !== current.writesExperimental) ||
    (body.approvalPolicy !== undefined && body.approvalPolicy !== current.approvalPolicy);
  if (
    (body.writes === true && !current.writes) ||
    (body.writesExperimental === true && !current.writesExperimental) ||
    (body.approvalPolicy === 'client' && current.approvalPolicy !== 'client')
  )
    q.requireOwner(WRITE_SWITCHES);
  const { quotas, ...rest } = body;
  const action = writeChange ? 'workspace.writes' : onlyQuotas(body) ? 'workspace.quotas' : undefined;
  return storage.workspaces.update(
    id,
    { ...defined(rest), ...(quotas === undefined ? {} : { quotas: defined(quotas) }) },
    { audit: q.audit({ targetId: id, workspaceId: id, ...(action === undefined ? {} : { action }) }) },
  );
}

/** Deletes a workspace with its grants; its device tokens are revoked in the same batch. */
export async function deleteWorkspace(q: OpContext, id: string): Promise<void> {
  const { storage } = q.deps;
  if ((await storage.workspaces.get(id)) === undefined) throw notFound('workspace');
  await storage.workspaces.delete(id, q.now, { audit: q.audit({ targetId: id, workspaceId: id }) });
}

/** Gives a person a grant on a workspace. Turning a data switch on needs an owner. */
export async function createGrant(q: OpContext, body: z.output<typeof GrantCreate>): Promise<GrantRecord> {
  const { storage } = q.deps;
  if (body.customerData || body.accounting) q.requireOwner(SWITCHES);
  if (body.writes) q.requireOwner(WRITE_SWITCHES);
  const workspace = await storage.workspaces.get(body.workspaceId);
  if (workspace === undefined) throw invalid('workspaceId', 'no workspace has that id');
  if ((await storage.users.get(body.userId)) === undefined) throw invalid('userId', 'no user has that id');
  if (body.shopIds !== undefined && workspace.role !== 'operator')
    throw invalid('shopIds', 'a shop allowlist only applies to operator workspaces');
  return storage.grants.create(
    {
      workspaceId: body.workspaceId,
      userId: body.userId,
      groups: body.groups,
      customerData: body.customerData,
      accounting: body.accounting,
      writes: body.writes,
      ...(body.shopIds === undefined ? {} : { shopIds: [...body.shopIds].sort((a, b) => a - b) }),
      ...(body.quotas === undefined ? {} : { quotas: defined(body.quotas) }),
    },
    q.now,
    { audit: q.audit({ workspaceId: body.workspaceId }) },
  );
}

/** Edits a grant. Turning a data switch on needs an owner; `shopIds: null` clears the allowlist. */
export async function updateGrant(
  q: OpContext,
  id: string,
  body: z.output<typeof GrantPatch>,
): Promise<GrantRecord> {
  const { storage } = q.deps;
  const current = await storage.grants.get(id);
  if (current === undefined) throw notFound('grant');
  if (
    (body.customerData === true && !current.customerData) ||
    (body.accounting === true && !current.accounting)
  )
    q.requireOwner(SWITCHES);
  if (body.writes === true && !current.writes) q.requireOwner(WRITE_SWITCHES);
  if (body.shopIds != null) {
    const workspace = await storage.workspaces.get(current.workspaceId);
    if (workspace?.role !== 'operator')
      throw invalid('shopIds', 'a shop allowlist only applies to operator workspaces');
  }
  const { shopIds, quotas, ...rest } = body;
  const action =
    body.writes !== undefined && body.writes !== current.writes
      ? 'grant.writes'
      : onlyQuotas(body)
        ? 'grant.quotas'
        : undefined;
  return storage.grants.update(
    id,
    {
      ...defined(rest),
      ...(shopIds === undefined
        ? {}
        : { shopIds: shopIds === null ? null : [...shopIds].sort((a, b) => a - b) }),
      ...(quotas === undefined ? {} : { quotas: defined(quotas) }),
    },
    {
      audit: q.audit({
        targetId: id,
        workspaceId: current.workspaceId,
        ...(action === undefined ? {} : { action }),
      }),
    },
  );
}

/** Removes a grant; the person's device tokens for that workspace are revoked in the same batch. */
export async function deleteGrant(q: OpContext, id: string): Promise<void> {
  const { storage } = q.deps;
  const current = await storage.grants.get(id);
  if (current === undefined) throw notFound('grant');
  await storage.grants.delete(id, q.now, {
    audit: q.audit({ targetId: id, workspaceId: current.workspaceId }),
  });
}

/** One shop as the picker shows it: the id and a cleaned, length-capped name (upstream text, shown as escaped data). */
export interface ShopChoice {
  readonly id: number;
  readonly name: string;
}

/** Most shops one picker loads: a single upstream page, so the cost of the screen does not depend on the marketplace. */
export const SHOP_PICKER_MAX = 100;
const SHOP_NAME_MAX = 80;

// biome-ignore lint/suspicious/noControlCharactersInRegex: stripping control characters is the point
const CONTROLS = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g;

/** The shops of a workspace's instance for the allowlist picker, read once through its stored operator credential. */
export async function listWorkspaceShops(
  q: OpContext,
  workspace: WorkspaceRecord,
): Promise<{ readonly status: 'ok'; readonly shops: ShopChoice[] } | { readonly status: 'unavailable' }> {
  const { storage } = q.deps;
  if (workspace.mode !== 'stored' || workspace.credentialId === undefined || workspace.role !== 'operator')
    return { status: 'unavailable' };
  try {
    const credential = await storage.credentials.get(workspace.credentialId);
    const instance = await storage.instances.get(workspace.instanceId);
    if (credential === undefined || instance === undefined || credential.role !== 'operator')
      return { status: 'unavailable' };
    const conn = connectionFor(instance, credential, await open(q, credential), credential.id);
    const { data } = await callMirakl(
      toolContext(q.deps, q.services, [conn], { requestId: q.requestId }),
      conn,
      operations.SHOPS,
      { query: { paginate: true, max: SHOP_PICKER_MAX, offset: 0 } },
    );
    const list =
      data !== null && typeof data === 'object' ? (data as Record<string, unknown>)['shops'] : undefined;
    const shops: ShopChoice[] = [];
    for (const item of Array.isArray(list) ? list : []) {
      if (item === null || typeof item !== 'object') continue;
      const r = item as Record<string, unknown>;
      const id = r['shop_id'];
      if (typeof id !== 'number' || !Number.isSafeInteger(id) || id < 1) continue;
      const raw = typeof r['shop_name'] === 'string' ? r['shop_name'] : '';
      const name = raw.replace(CONTROLS, ' ').replace(/\s+/g, ' ').trim().slice(0, SHOP_NAME_MAX);
      shops.push({ id, name });
      if (shops.length >= SHOP_PICKER_MAX) break;
    }
    return { status: 'ok', shops };
  } catch (error) {
    // Never the exception's text: it may carry upstream wording. The kind is enough for the log.
    q.deps.logger.warn('shop list for the allowlist picker failed', {
      requestId: q.requestId,
      error: error instanceof Error ? error.name : 'unknown',
    });
    return { status: 'unavailable' };
  }
}

export function workspaceRoutes(r: Router): void {
  const { storage } = r.deps;

  r.route('GET', '/workspaces', {}, async (q) => {
    const page = await storage.workspaces.list(pageRequest(q.query(PageQuery)));
    return { body: listBody(page) };
  });

  r.route('GET', '/workspaces/:id', {}, async (q) => {
    const w = await storage.workspaces.get(q.id('workspace'));
    if (w === undefined) throw notFound('workspace');
    return { body: w };
  });

  r.route('GET', '/workspaces/:id/usage', {}, async (q) => {
    const usage = await workspaceUsage(q, q.id('workspace'), pageRequest(q.query(PageQuery)));
    return {
      body: {
        dayResetsAt: usage.dayResetsAt,
        monthResetsAt: usage.monthResetsAt,
        ...listBody(usage, (i) => ({
          grantId: i.grant.id,
          userId: i.grant.userId,
          ...(i.user === undefined ? {} : { email: i.user.email }),
          quotas: i.quotas,
          ...(i.usage === undefined ? {} : { usage: i.usage }),
        })),
      },
    };
  });

  r.route('POST', '/workspaces', { action: 'workspace.create' }, async (q) => {
    const body = await q.body(WorkspaceCreate);
    return { status: 201, body: await createWorkspace(q, body) };
  });

  r.route('PATCH', '/workspaces/:id', { action: 'workspace.update' }, async (q) => {
    const id = q.id('workspace');
    const body = await q.body(WorkspacePatch);
    return { body: await updateWorkspace(q, id, body) };
  });

  r.route('DELETE', '/workspaces/:id', { action: 'workspace.delete' }, async (q) => {
    await deleteWorkspace(q, q.id('workspace'));
    return {};
  });

  // ---- grants ----------------------------------------------------------------------------------------------

  r.route('GET', '/grants', {}, async (q) => {
    const f = q.query(GrantQuery);
    const page = await storage.grants.list({
      ...pageRequest(f),
      ...(f.workspaceId === undefined ? {} : { workspaceId: f.workspaceId }),
      ...(f.userId === undefined ? {} : { userId: f.userId }),
    });
    return { body: listBody(page) };
  });

  r.route('GET', '/grants/:id', {}, async (q) => {
    const g = await storage.grants.get(q.id('grant'));
    if (g === undefined) throw notFound('grant');
    return { body: g };
  });

  r.route('POST', '/grants', { action: 'grant.create' }, async (q) => {
    const body = await q.body(GrantCreate);
    return { status: 201, body: await createGrant(q, body) };
  });

  r.route('PATCH', '/grants/:id', { action: 'grant.update' }, async (q) => {
    const id = q.id('grant');
    const body = await q.body(GrantPatch);
    return { body: await updateGrant(q, id, body) };
  });

  r.route('DELETE', '/grants/:id', { action: 'grant.delete' }, async (q) => {
    await deleteGrant(q, q.id('grant'));
    return {};
  });
}
