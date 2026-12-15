// SPDX-License-Identifier: Apache-2.0
// /me and /users. Admins manage members; owners manage admins and owners. Nobody removes the last owner.
import type { UserRecord, UserRole } from '@mirakl-bridge/storage';
import { listBody, pageRequest, type Router } from './api.ts';
import { conflict, forbidden, isStorageError, notFound } from './errors.ts';
import { PageQuery, UserCreate, UserPatch } from './schemas.ts';
import { tokenView } from './views.ts';

const privileged = (role: UserRole): boolean => role === 'owner' || role === 'admin';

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

  r.route('POST', '/users', { action: 'user.create' }, async (q) => {
    const body = await q.body(UserCreate);
    if (privileged(body.role)) q.requireOwner('create an admin or an owner');
    const user = await storage.users.create({ name: body.name, email: body.email, role: body.role }, q.now, {
      audit: q.audit(),
    });
    return { status: 201, body: user };
  });

  r.route('PATCH', '/users/:id', { action: 'user.update' }, async (q) => {
    const id = q.id('user');
    const body = await q.body(UserPatch);
    const target = await storage.users.get(id);
    if (target === undefined) throw notFound('user');

    const roleChange = body.role !== undefined && body.role !== target.role;
    const disableChange = body.disabled !== undefined && body.disabled !== (target.disabledAt !== undefined);
    const rename = body.name !== undefined && body.name !== target.name;
    const ownerOnly =
      (roleChange && (privileged(target.role) || privileged(body.role as UserRole))) ||
      (disableChange && privileged(target.role)) ||
      (rename && privileged(target.role) && target.id !== q.actor.user.id);
    if (ownerOnly && !q.isOwner)
      throw forbidden(
        'Only an owner can change an admin or an owner, or make someone one.',
        'Ask an owner to do this.',
      );

    const patch: { name?: string; role?: UserRole; disabledAt?: number | null } = {};
    if (body.name !== undefined) patch.name = body.name;
    if (body.role !== undefined) patch.role = body.role;
    if (body.disabled !== undefined) patch.disabledAt = body.disabled ? (target.disabledAt ?? q.now) : null;
    // The last-owner rule is decided inside the update statement, so two demotions at once cannot both pass.
    let user: UserRecord;
    try {
      user = await storage.users.update(id, patch, { audit: q.audit({ targetId: id }), keepOneOwner: true });
    } catch (e) {
      if (isStorageError(e) && e.code === 'conflict' && /last enabled owner/.test(e.message))
        throw conflict(
          'This is the last owner: it cannot be demoted or disabled.',
          'Make another user an owner first.',
        );
      throw e;
    }
    return { body: user };
  });

  // Right to erasure: the person's name and email go, their tokens and grants with them. Audit rows never held
  // personal data, only the user id, so they stay.
  r.route('POST', '/users/:id/erase', { action: 'user.erase', ownerOnly: true }, async (q) => {
    const id = q.id('user');
    if ((await storage.users.get(id)) === undefined) throw notFound('user');
    try {
      return { body: await storage.users.erase(id, q.now, { audit: q.audit({ targetId: id }) }) };
    } catch (e) {
      if (isStorageError(e) && e.code === 'conflict')
        throw conflict('This is the last owner: it cannot be erased.', 'Make another user an owner first.');
      throw e;
    }
  });
}
