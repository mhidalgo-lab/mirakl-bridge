// SPDX-License-Identifier: Apache-2.0
// /me and /users. Admins manage members; owners manage admins and owners. Nobody removes the last owner.
import type { Storage, UserRecord, UserRole } from '@mirakl-bridge/storage';
import { listBody, pageRequest, type Router } from './api.ts';
import { conflict, forbidden, isStorageError, notFound } from './errors.ts';
import { isOwnerContext, type OpContext, opAudit } from './ops.ts';
import { PageQuery, UserCreate, UserPatch } from './schemas.ts';
import { tokenView } from './views.ts';

export const privileged = (role: UserRole): boolean => role === 'owner' || role === 'admin';

const OWNER_ONLY_CHANGE = forbidden(
  'Only an owner can change an admin or an owner, or make someone one.',
  'Ask an owner to do this.',
);

// ---- shared operations: the admin API and the panel both call these ----------------------------------------------

/** Creates a person. Only an owner makes an admin or an owner. */
export async function createUser(
  ctx: OpContext,
  input: { name: string; email: string; role: UserRole },
): Promise<UserRecord> {
  if (privileged(input.role) && !isOwnerContext(ctx))
    throw forbidden(
      'Only an owner can create an admin or an owner.',
      'Ask an owner to do this, or to make you one.',
    );
  return ctx.deps.storage.users.create(input, ctx.now, { audit: opAudit(ctx, 'user.create') });
}

/**
 * Renames, changes the role of, disables or enables a person. Only an owner touches an admin or an owner, or makes
 * someone one; with `refuseOwnRoleChange` (the panel) nobody changes their own role; the last enabled owner stays (decided inside the update statement, so two
 * demotions at once cannot both pass). A role change, a demotion or a disable ends the person's sessions in that batch.
 */
export async function updateUser(
  ctx: OpContext,
  id: string,
  body: { name?: string | undefined; role?: UserRole | undefined; disabled?: boolean | undefined },
  options: { refuseOwnRoleChange?: boolean } = {},
): Promise<UserRecord> {
  const { storage } = ctx.deps;
  const target = await storage.users.get(id);
  if (target === undefined) throw notFound('user');

  const roleChange = body.role !== undefined && body.role !== target.role;
  const disableChange = body.disabled !== undefined && body.disabled !== (target.disabledAt !== undefined);
  const rename = body.name !== undefined && body.name !== target.name;
  const ownerOnly =
    (roleChange && (privileged(target.role) || privileged(body.role as UserRole))) ||
    (disableChange && privileged(target.role)) ||
    (rename && privileged(target.role) && target.id !== ctx.actor.user.id);
  if (ownerOnly && !isOwnerContext(ctx)) throw OWNER_ONLY_CHANGE;
  if (options.refuseOwnRoleChange === true && roleChange && target.id === ctx.actor.user.id)
    throw forbidden('You cannot change your own role.', 'Ask another owner to do this.');

  const patch: { name?: string; role?: UserRole; disabledAt?: number | null } = {};
  if (body.name !== undefined) patch.name = body.name;
  if (body.role !== undefined) patch.role = body.role;
  if (body.disabled !== undefined) patch.disabledAt = body.disabled ? (target.disabledAt ?? ctx.now) : null;
  try {
    return await storage.users.update(id, patch, {
      audit: opAudit(ctx, 'user.update', { targetId: id }),
      keepOneOwner: true,
    });
  } catch (e) {
    if (isStorageError(e) && e.code === 'conflict' && /last enabled owner/.test(e.message))
      throw conflict(
        'This is the last owner: it cannot be demoted or disabled.',
        'Make another user an owner first.',
      );
    throw e;
  }
}

/**
 * Right to erasure: the person's name and email go, their tokens and grants with them. Audit rows never held personal
 * data, only the user id, so they stay.
 */
export async function eraseUser(ctx: OpContext, id: string): Promise<UserRecord> {
  const { storage } = ctx.deps;
  if (!isOwnerContext(ctx))
    throw forbidden('Only an owner can do this.', 'Ask an owner to do this, or to make you one.');
  if ((await storage.users.get(id)) === undefined) throw notFound('user');
  try {
    return await storage.users.erase(id, ctx.now, { audit: opAudit(ctx, 'user.erase', { targetId: id }) });
  } catch (e) {
    if (isStorageError(e) && e.code === 'conflict')
      throw conflict('This is the last owner: it cannot be erased.', 'Make another user an owner first.');
    throw e;
  }
}

/** Reads the target and applies the owner boundary shared by unbinding and ending sessions. */
async function privilegedTarget(ctx: OpContext, storage: Storage, id: string): Promise<UserRecord> {
  const target = await storage.users.get(id);
  if (target === undefined) throw notFound('user');
  if (privileged(target.role) && !isOwnerContext(ctx))
    throw forbidden('Only an owner can do this to an admin or an owner.', 'Ask an owner to do this.');
  return target;
}

/** Removes the person's bound identity and ends their sessions in one batch; their next sign-in binds again by email. */
export async function unbindUser(ctx: OpContext, id: string): Promise<void> {
  const { storage } = ctx.deps;
  await privilegedTarget(ctx, storage, id);
  const done = await storage.identities.unbind(id, {
    audit: opAudit(ctx, 'identity.unbind', { targetId: id }),
  });
  if (!done) throw notFound('identity');
}

/** Ends every browser session of a person; returns how many there were. */
export async function endUserSessions(ctx: OpContext, id: string): Promise<number> {
  const { storage } = ctx.deps;
  await privilegedTarget(ctx, storage, id);
  return storage.sessions.deleteForUser(id, { audit: opAudit(ctx, 'session.revoke', { targetId: id }) });
}

/**
 * Ends every browser session on the server, the caller's own included (ADR-0039): after an incident any of them may be
 * the stolen one. Owner only. Device tokens, admin tokens and OAuth connections are not sessions and keep working.
 */
export async function endAllSessions(ctx: OpContext): Promise<number> {
  ctx.requireOwner('end every session');
  return ctx.deps.storage.sessions.deleteAll({ audit: opAudit(ctx, 'session.revoke-all') });
}

export function userRoutes(r: Router): void {
  const { storage } = r.deps;

  r.route('GET', '/me', {}, async (q) => ({
    body: { user: q.actor.user, token: tokenView(q.actor.token) },
  }));

  r.route('GET', '/users', {}, async (q) => {
    const page = await storage.users.list(pageRequest(q.query(PageQuery)));
    return { body: listBody(page) };
  });

  r.route('GET', '/users/:id', {}, async (q) => {
    const user = await storage.users.get(q.id('user'));
    if (user === undefined) throw notFound('user');
    return { body: user };
  });

  r.route('POST', '/sessions/end-all', { action: 'session.revoke-all', ownerOnly: true }, async (q) => {
    return { body: { ended: await endAllSessions(q) } };
  });

  r.route('POST', '/users', { action: 'user.create' }, async (q) => {
    const body = await q.body(UserCreate);
    return { status: 201, body: await createUser(q, body) };
  });

  r.route('PATCH', '/users/:id', { action: 'user.update' }, async (q) => {
    const id = q.id('user');
    const body = await q.body(UserPatch);
    return { body: await updateUser(q, id, body) };
  });

  r.route('POST', '/users/:id/erase', { action: 'user.erase', ownerOnly: true }, async (q) => {
    return { body: await eraseUser(q, q.id('user')) };
  });

  r.route('POST', '/users/:id/unbind', { action: 'identity.unbind' }, async (q) => {
    await unbindUser(q, q.id('user'));
    return {};
  });
}
