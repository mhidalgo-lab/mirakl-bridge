// SPDX-License-Identifier: Apache-2.0
// /workspaces and /grants. Open to admins: they decide who may use which connection, not which connections exist.
import { defined, listBody, pageRequest, type Router } from './api.ts';
import { invalid, notFound } from './errors.ts';
import {
  GrantCreate,
  GrantPatch,
  GrantQuery,
  PageQuery,
  WorkspaceCreate,
  WorkspacePatch,
} from './schemas.ts';

const SWITCHES = 'turn on customer data or accounting documents';

export function workspaceRoutes(r: Router): void {
  const { storage, config } = r.deps;

  r.route('GET', '/workspaces', {}, async (q) => {
    const page = await storage.workspaces.list(pageRequest(q.query(PageQuery)));
    return { body: listBody(page) };
  });

  r.route('GET', '/workspaces/:id', {}, async (q) => {
    const w = await storage.workspaces.get(q.id('workspace'));
    if (w === undefined) throw notFound('workspace');
    return { body: w };
  });

  r.route('POST', '/workspaces', { action: 'workspace.create' }, async (q) => {
    const body = await q.body(WorkspaceCreate);
    if (body.customerData || body.accounting) q.requireOwner(SWITCHES);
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
    } else {
      if (body.credentialId === undefined)
        throw invalid('credentialId', 'is required for a stored workspace');
      const credential = await storage.credentials.get(body.credentialId);
      if (credential === undefined) throw invalid('credentialId', 'no credential has that id');
      if (credential.instanceId !== body.instanceId)
        throw invalid('credentialId', 'the credential belongs to another instance');
      if (body.role !== undefined && body.role !== credential.role)
        throw invalid('role', 'must match the credential role (leave it out for a stored workspace)');
      role = credential.role;
    }
    const w = await storage.workspaces.create(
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
        ...(body.locale === undefined ? {} : { locale: body.locale }),
      },
      q.now,
      { audit: q.audit() },
    );
    return { status: 201, body: w };
  });

  r.route('PATCH', '/workspaces/:id', { action: 'workspace.update' }, async (q) => {
    const id = q.id('workspace');
    const body = await q.body(WorkspacePatch);
    const current = await storage.workspaces.get(id);
    if (current === undefined) throw notFound('workspace');
    if (
      (body.customerData === true && !current.customerData) ||
      (body.accounting === true && !current.accounting)
    )
      q.requireOwner(SWITCHES);
    const w = await storage.workspaces.update(id, defined(body), {
      audit: q.audit({ targetId: id, workspaceId: id }),
    });
    return { body: w };
  });

  r.route('DELETE', '/workspaces/:id', { action: 'workspace.delete' }, async (q) => {
    const id = q.id('workspace');
    if ((await storage.workspaces.get(id)) === undefined) throw notFound('workspace');
    await storage.workspaces.delete(id, q.now, { audit: q.audit({ targetId: id, workspaceId: id }) });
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
    if (body.customerData || body.accounting) q.requireOwner(SWITCHES);
    const workspace = await storage.workspaces.get(body.workspaceId);
    if (workspace === undefined) throw invalid('workspaceId', 'no workspace has that id');
    if ((await storage.users.get(body.userId)) === undefined) throw invalid('userId', 'no user has that id');
    if (body.shopIds !== undefined && workspace.role !== 'operator')
      throw invalid('shopIds', 'a shop allowlist only applies to operator workspaces');
    const g = await storage.grants.create(
      {
        workspaceId: body.workspaceId,
        userId: body.userId,
        groups: body.groups,
        customerData: body.customerData,
        accounting: body.accounting,
        ...(body.shopIds === undefined ? {} : { shopIds: [...body.shopIds].sort((a, b) => a - b) }),
      },
      q.now,
      { audit: q.audit({ workspaceId: body.workspaceId }) },
    );
    return { status: 201, body: g };
  });

  r.route('PATCH', '/grants/:id', { action: 'grant.update' }, async (q) => {
    const id = q.id('grant');
    const body = await q.body(GrantPatch);
    const current = await storage.grants.get(id);
    if (current === undefined) throw notFound('grant');
    if (
      (body.customerData === true && !current.customerData) ||
      (body.accounting === true && !current.accounting)
    )
      q.requireOwner(SWITCHES);
    if (body.shopIds != null) {
      const workspace = await storage.workspaces.get(current.workspaceId);
      if (workspace?.role !== 'operator')
        throw invalid('shopIds', 'a shop allowlist only applies to operator workspaces');
    }
    const { shopIds, ...rest } = body;
    const g = await storage.grants.update(
      id,
      {
        ...defined(rest),
        ...(shopIds === undefined
          ? {}
          : { shopIds: shopIds === null ? null : [...shopIds].sort((a, b) => a - b) }),
      },
      { audit: q.audit({ targetId: id, workspaceId: current.workspaceId }) },
    );
    return { body: g };
  });

  r.route('DELETE', '/grants/:id', { action: 'grant.delete' }, async (q) => {
    const id = q.id('grant');
    const current = await storage.grants.get(id);
    if (current === undefined) throw notFound('grant');
    await storage.grants.delete(id, q.now, {
      audit: q.audit({ targetId: id, workspaceId: current.workspaceId }),
    });
    return {};
  });
}
