// SPDX-License-Identifier: Apache-2.0
// Panel screens: people (ADR-0022, P4-04): users, their identity and sessions, and tokens. Every change goes through
// the shared operations of `admin/users.ts` and `admin/tokens.ts`, the same ones the admin API calls, so one role
// check, one validation and one audit row serve both. A refusal of the rules leaves the `refused` audit row the API
// leaves. Creating admin tokens stays CLI-only.
import {
  CONFIRM_FIELD,
  type FlashCode,
  flashFromQuery,
  flashLocation,
  type PanelRole,
  type TokenRow,
  tokenCreatedPage,
  tokenCreatePage,
  tokenDetailPage,
  tokensListPage,
  type UserRow,
  userCreatePage,
  userDetailPage,
  usersListPage,
} from '@mirakl-bridge/admin-ui';
import { isRecentAuth } from '@mirakl-bridge/auth';
import type { TokenRecord, UserRecord } from '@mirakl-bridge/storage';
import type { Context, Hono } from 'hono';
import { toApiError } from '../../admin/api.ts';
import { ApiError, isStorageError } from '../../admin/errors.ts';
import { makeOpContext, type OpContext, recordRefusal } from '../../admin/ops.ts';
import { IdParam } from '../../admin/schemas.ts';
import { createToken, revokeToken } from '../../admin/tokens.ts';
import {
  createUser,
  endAllSessions,
  endUserSessions,
  eraseUser,
  privileged,
  unbindUser,
  updateUser,
} from '../../admin/users.ts';
import type { AppVariables } from '../../mcp.ts';
import { clearCookie, htmlResponse, redirectResponse } from '../http.ts';
import { type PanelGuards, type PanelKit, reauthRedirect, requestIdOf } from '../middleware.ts';

type C = Context<{ Variables: AppVariables }>;

const PAGE_SIZE = 25;
const ROLES: readonly PanelRole[] = ['member', 'admin', 'owner'];
const EMAIL_PREFIX = /^[\x21-\x7e]{1,64}$/;
const USERS = '/admin/users';
const TOKENS = '/admin/tokens';

const text = (v: unknown, max = 500): string | undefined =>
  typeof v === 'string' && v.length <= max ? v.trim() : undefined;
const isRole = (v: unknown): v is PanelRole =>
  typeof v === 'string' && (ROLES as readonly string[]).includes(v);

/** The fixed flash sentence for a refusal. Nothing of the error's own text is ever shown. */
function flashOf(err: ApiError): FlashCode {
  switch (err.status) {
    case 403:
      return /own role/.test(err.message) ? 'own_role' : 'not_allowed';
    case 404:
      return 'not_found';
    case 409:
      return /last owner/.test(err.message) ? 'last_owner' : 'conflict';
    case 429:
      return 'rate_limited';
    case 400:
    case 413:
    case 415:
    case 422:
      return 'invalid';
    default:
      return 'failed';
  }
}

/** Which field of the token form a refusal of `createToken` is about, in fixed words. */
function tokenRefusal(err: ApiError): { email?: string; workspace?: string; name?: string } {
  if (/^name:/.test(err.message)) return { name: 'Use a label without control or invisible characters.' };
  if (/has no grant/.test(err.message))
    return {
      workspace:
        'The person has no grant on this workspace. Open the workspace, Grants, "Add a person", then try again.',
    };
  if (/is disabled/.test(err.message)) return { email: 'This person is disabled.' };
  return { workspace: 'Check that the person is enabled and has a grant on this workspace.' };
}

export function registerPeopleScreens(
  app: Hono<{ Variables: AppVariables }>,
  kit: PanelKit,
  g: PanelGuards,
): void {
  const { deps } = kit;
  const { storage } = deps;
  const admin = [g.requireSession, g.requireRole('admin')] as const;
  const change = [...admin, g.requireCsrf] as const;
  const sensitive = [...change, g.requireRecentAuth] as const;

  const frame = (c: C, flash?: ReturnType<typeof flashFromQuery>) => {
    const s = c.get('session');
    return {
      user: { name: s.name, role: s.role, csrf: s.csrf },
      flash: flash ?? flashFromQuery(c.req.query('flash')),
    };
  };

  /** The operation context: the signed-in person read fresh (their role may have changed since the page loaded). */
  async function opContext(c: C): Promise<OpContext | undefined> {
    const actor = await storage.users.get(c.get('session').userId);
    if (actor === undefined || actor.disabledAt !== undefined) return undefined;
    return makeOpContext({
      deps,
      services: kit.services,
      user: actor,
      now: deps.clock.now(),
      requestId: requestIdOf(deps),
    });
  }
  const notFoundPage = (): Response => kit.errorPage(404, 'Not found', 'That page does not exist.');
  const idOf = (c: C): string | undefined => {
    const parsed = IdParam.safeParse(c.req.param('id'));
    return parsed.success ? parsed.data : undefined;
  };
  const back = (path: string, code: FlashCode): Response => redirectResponse(flashLocation(path, code));

  /** Re-authentication when the guard would ask for it (for routes where only some actions are sensitive). */
  const stale = (c: C): Response | undefined =>
    isRecentAuth(c.get('session').authenticatedAt, deps.clock.now()) ? undefined : reauthRedirect(c);

  /** Runs a shared operation and answers the redirect; a refusal leaves its audit row and a fixed flash. */
  async function perform(
    c: C,
    action: string,
    targetId: string | undefined,
    to: string,
    ok: FlashCode,
    run: (ctx: OpContext) => Promise<unknown>,
    toOnRefused = to,
  ): Promise<Response> {
    const ctx = await opContext(c);
    if (ctx === undefined) return kit.errorPage(403, 'Not allowed', 'Your role does not allow this.');
    try {
      await run(ctx);
      return back(to, ok);
    } catch (e) {
      const err = toApiError(e, deps, ctx.requestId);
      if (err.status >= 400 && err.status < 500 && err.status !== 429)
        await recordRefusal(ctx, action, err, targetId);
      return back(toOnRefused, flashOf(err));
    }
  }

  const confirmed = async (c: C): Promise<boolean> =>
    ((await c.req.parseBody().catch(() => ({}))) as Record<string, unknown>)[CONFIRM_FIELD] === 'yes';

  const userRow = (u: UserRecord): UserRow => ({
    id: u.id,
    name: u.name,
    email: u.email,
    role: u.role,
    createdAt: u.createdAt,
    disabled: u.disabledAt !== undefined,
  });

  // ---- users ---------------------------------------------------------------------------------------------------

  app.get(USERS, ...admin, async (c) => {
    const query = c.req.query();
    const q = text(query['q'], 200)?.toLowerCase() ?? '';
    const roleParam = query['role'] ?? '';
    const statusParam = query['status'] ?? '';
    let invalid = false;
    let emailPrefix: string | undefined;
    if (q !== '') {
      if (EMAIL_PREFIX.test(q)) emailPrefix = q;
      else invalid = true;
    }
    const role = isRole(roleParam) ? roleParam : undefined;
    if (roleParam !== '' && role === undefined) invalid = true;
    const status = statusParam === 'enabled' || statusParam === 'disabled' ? statusParam : undefined;
    if (statusParam !== '' && status === undefined) invalid = true;
    try {
      const page = await storage.users.find({
        limit: PAGE_SIZE,
        ...(emailPrefix === undefined ? {} : { emailPrefix }),
        ...(role === undefined ? {} : { role }),
        ...(status === undefined ? {} : { disabled: status === 'disabled' }),
        ...(query['after'] === undefined || query['after'] === '' ? {} : { after: query['after'] }),
      });
      return htmlResponse(
        usersListPage({
          ...frame(c, invalid ? flashFromQuery('invalid') : undefined),
          rows: page.items.map(userRow),
          canEndAllSessions: c.get('session').role === 'owner',
          filters: { q: emailPrefix, role, status },
          next: page.next,
        }),
      );
    } catch (e) {
      if (isStorageError(e) && e.code === 'invalid') return back(USERS, 'invalid');
      throw e;
    }
  });

  const creatableRoles = (c: C): PanelRole[] =>
    c.get('session').role === 'owner' ? ['member', 'admin', 'owner'] : ['member'];

  app.get(`${USERS}/new`, ...admin, (c) =>
    htmlResponse(userCreatePage({ ...frame(c), roles: creatableRoles(c) })),
  );

  // The owner's own session ends too, so the answer is the sign-in page and a cleared cookie (ADR-0039).
  app.post(
    `${USERS}/end-all-sessions`,
    g.requireSession,
    g.requireRole('owner'),
    g.requireCsrf,
    g.requireRecentAuth,
    async (c) => {
      if (!(await confirmed(c))) return back(USERS, 'confirm_needed');
      const ctx = await opContext(c);
      if (ctx === undefined) return kit.errorPage(403, 'Not allowed', 'Your role does not allow this.');
      await endAllSessions(ctx);
      return redirectResponse('/auth/sign-in?notice=all-ended', [
        clearCookie(kit.sessionCookie, kit.secureCookies),
      ]);
    },
  );

  app.post(USERS, ...change, async (c) => {
    const form = (await c.req.parseBody().catch(() => ({}))) as Record<string, unknown>;
    const name = text(form['name'], 200);
    const email = text(form['email'], 254)?.toLowerCase();
    const role = form['role'] ?? 'member';
    if (
      name === undefined ||
      name === '' ||
      email === undefined ||
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
      !isRole(role)
    )
      return htmlResponse(
        userCreatePage({
          ...frame(c, flashFromQuery('invalid')),
          roles: creatableRoles(c),
          values: { name: name ?? '', email: email ?? '' },
        }),
        422,
      );
    if (role !== 'member') {
      const redo = stale(c);
      if (redo !== undefined) return redo;
    }
    const ctx = await opContext(c);
    if (ctx === undefined) return kit.errorPage(403, 'Not allowed', 'Your role does not allow this.');
    try {
      const user = await createUser(ctx, { name, email, role });
      return back(`${USERS}/${user.id}`, 'created');
    } catch (e) {
      const err = toApiError(e, deps, ctx.requestId);
      if (err.status >= 400 && err.status < 500 && err.status !== 429)
        await recordRefusal(ctx, 'user.create', err);
      if (err.status === 409 || err.status === 422 || err.status === 400)
        return htmlResponse(
          userCreatePage({
            ...frame(c, flashFromQuery(err.status === 409 ? 'conflict' : 'invalid')),
            roles: creatableRoles(c),
            values: { name, email, role },
          }),
          err.status === 409 ? 409 : 422,
        );
      return back(USERS, flashOf(err));
    }
  });

  app.get(`${USERS}/:id`, ...admin, async (c) => {
    const id = idOf(c);
    const ctx = await opContext(c);
    if (id === undefined || ctx === undefined) return notFoundPage();
    const person = await storage.users.get(id);
    if (person === undefined) return notFoundPage();
    const now = ctx.now;
    const identity = await storage.identities.byUser(id);
    const sessions = (await storage.sessions.recentForUser(id, 25)).filter(
      (s) => s.expiresAt > now && s.lastSeenAt > now - kit.limits.idleMs,
    );
    const grantPage = await storage.grants.list({ userId: id, limit: 10 });
    const grants = await Promise.all(
      grantPage.items.map(async (gr) => ({
        workspaceId: gr.workspaceId,
        workspaceName: (await storage.workspaces.get(gr.workspaceId))?.name ?? gr.workspaceId,
        groups: gr.groups,
      })),
    );
    const isOwner = ctx.actor.user.role === 'owner';
    const manage = isOwner || !privileged(person.role);
    const self = ctx.actor.user.id === person.id;
    return htmlResponse(
      userDetailPage({
        ...frame(c),
        person: userRow(person),
        identity:
          identity === undefined
            ? undefined
            : {
                provider: identity.provider,
                email: identity.email,
                createdAt: identity.createdAt,
                lastSignInAt: identity.lastSignInAt,
              },
        sessions: sessions.map((s) => ({
          createdAt: s.createdAt,
          lastSeenAt: s.lastSeenAt,
          provider: s.provider,
        })),
        grants,
        moreGrants: grantPage.next !== undefined,
        tokens: {
          device: await storage.tokens.countLive(id, 'device', now),
          admin: await storage.tokens.countLive(id, 'admin', now),
        },
        can: {
          role: isOwner && !self,
          disable: manage && !self,
          erase: isOwner && !self,
          unbind: manage && !self,
          endSessions: manage && !self,
          // Device tokens for someone else are owner-only (ADR-0022, amended during P4-09); admins make their own.
          addToken: person.disabledAt === undefined && (isOwner || self),
        },
        roles: isOwner ? ROLES : [],
        self,
      }),
    );
  });

  const userAction = (
    path: string,
    action: string,
    ok: FlashCode,
    o: {
      danger: boolean;
      toList?: boolean;
      run: (ctx: OpContext, id: string, form: Record<string, unknown>) => Promise<unknown>;
    },
  ): void => {
    app.post(`${USERS}/:id/${path}`, ...sensitive, async (c) => {
      const id = idOf(c);
      if (id === undefined) return notFoundPage();
      const here = `${USERS}/${id}`;
      const form = (await c.req.parseBody().catch(() => ({}))) as Record<string, unknown>;
      if (o.danger && form[CONFIRM_FIELD] !== 'yes') return back(here, 'confirm_needed');
      return perform(
        c,
        action,
        id,
        o.toList === true ? USERS : here,
        ok,
        (ctx) => o.run(ctx, id, form),
        here,
      );
    });
  };

  userAction('role', 'user.update', 'saved', {
    danger: false,
    run: async (ctx, id, form) => {
      if (!isRole(form['role'])) throw new ApiError(422, 'MB_INPUT_INVALID', 'role: is not valid');
      await updateUser(ctx, id, { role: form['role'] }, { refuseOwnRoleChange: true });
    },
  });
  userAction('disable', 'user.update', 'disabled', {
    danger: true,
    run: (ctx, id) => updateUser(ctx, id, { disabled: true }),
  });
  userAction('enable', 'user.update', 'enabled', {
    danger: false,
    run: (ctx, id) => updateUser(ctx, id, { disabled: false }),
  });
  userAction('erase', 'user.erase', 'erased', {
    danger: true,
    toList: true,
    run: (ctx, id) => eraseUser(ctx, id),
  });
  userAction('unbind', 'identity.unbind', 'unbound', { danger: true, run: (ctx, id) => unbindUser(ctx, id) });

  // Ending sessions is not on the re-authentication list: it only signs someone out.
  app.post(`${USERS}/:id/sessions`, ...change, async (c) => {
    const id = idOf(c);
    if (id === undefined) return notFoundPage();
    const here = `${USERS}/${id}`;
    if (!(await confirmed(c))) return back(here, 'confirm_needed');
    return perform(c, 'session.revoke', id, here, 'sessions_ended', (ctx) => endUserSessions(ctx, id));
  });

  // ---- tokens --------------------------------------------------------------------------------------------------

  const tokenRows = async (items: readonly TokenRecord[], now: number): Promise<TokenRow[]> => {
    const users = new Map<string, string>();
    const spaces = new Map<string, string>();
    const rows: TokenRow[] = [];
    for (const t of items) {
      if (!users.has(t.userId)) users.set(t.userId, (await storage.users.get(t.userId))?.name ?? t.userId);
      if (t.workspaceId !== undefined && !spaces.has(t.workspaceId))
        spaces.set(t.workspaceId, (await storage.workspaces.get(t.workspaceId))?.name ?? t.workspaceId);
      rows.push({
        id: t.id,
        kind: t.kind,
        name: t.name,
        userId: t.userId,
        userName: users.get(t.userId) ?? t.userId,
        ...(t.workspaceId === undefined
          ? {}
          : { workspaceId: t.workspaceId, workspaceName: spaces.get(t.workspaceId) }),
        createdAt: t.createdAt,
        expiresAt: t.expiresAt,
        revokedAt: t.revokedAt,
        lastUsedAt: t.lastUsedAt,
        status:
          t.revokedAt !== undefined
            ? 'revoked'
            : t.expiresAt !== undefined && t.expiresAt <= now
              ? 'expired'
              : 'live',
      });
    }
    return rows;
  };

  app.get(TOKENS, ...admin, async (c) => {
    const query = c.req.query();
    const pick = (k: string): string | undefined => {
      const v = query[k];
      if (v === undefined || v === '') return undefined;
      return IdParam.safeParse(v).success ? v : undefined;
    };
    const user = pick('user');
    const workspace = pick('workspace');
    const kind = query['kind'] === 'device' || query['kind'] === 'admin' ? query['kind'] : undefined;
    const invalid =
      (query['user'] ?? '') !== (user ?? '') ||
      (query['workspace'] ?? '') !== (workspace ?? '') ||
      ((query['kind'] ?? '') !== '' && kind === undefined);
    try {
      const page = await storage.tokens.list({
        limit: PAGE_SIZE,
        ...(user === undefined ? {} : { userId: user }),
        ...(workspace === undefined ? {} : { workspaceId: workspace }),
        ...(kind === undefined ? {} : { kind }),
        ...(query['after'] === undefined || query['after'] === '' ? {} : { after: query['after'] }),
      });
      return htmlResponse(
        tokensListPage({
          ...frame(c, invalid ? flashFromQuery('invalid') : undefined),
          rows: await tokenRows(page.items, deps.clock.now()),
          filters: { user, workspace, kind },
          next: page.next,
        }),
      );
    } catch (e) {
      if (isStorageError(e) && e.code === 'invalid') return back(TOKENS, 'invalid');
      throw e;
    }
  });

  const personOf = async (id: string | undefined) => {
    if (id === undefined || !IdParam.safeParse(id).success) return undefined;
    const u = await storage.users.get(id);
    return u === undefined ? undefined : { id: u.id, name: u.name, email: u.email };
  };

  /**
   * The workspaces offered in the token form, by name. A personal workspace is left out unless the form is for the
   * signed-in person: nobody else may make its tokens. Undefined when they do not fit one page: the slug is typed.
   */
  const workspaceChoices = async (
    forSelf: boolean,
  ): Promise<{ slug: string; name: string }[] | undefined> => {
    const page = await storage.workspaces.list({ limit: 100 });
    if (page.next !== undefined) return undefined;
    return page.items
      .filter((w) => forSelf || w.mode !== 'personal')
      .map((w) => ({ slug: w.slug, name: w.name }))
      .sort((a, b) => a.name.localeCompare(b.name));
  };

  // An owner picks the person; an admin makes tokens for themself only, so the form fixes the person to them.
  app.get(`${TOKENS}/new`, ...admin, async (c) => {
    const session = c.get('session');
    const person =
      session.role === 'owner' ? await personOf(c.req.query('user')) : await personOf(session.userId);
    const workspaces = await workspaceChoices(person?.id === session.userId);
    return htmlResponse(
      tokenCreatePage({ ...frame(c), person, workspaces, selfOnly: session.role !== 'owner' }),
    );
  });

  app.post(TOKENS, ...change, async (c) => {
    const form = (await c.req.parseBody().catch(() => ({}))) as Record<string, unknown>;
    const values = {
      email: text(form['email'], 254) ?? '',
      workspace: text(form['workspace'], 100) ?? '',
      name: text(form['name'], 100) ?? '',
      days: text(form['days'], 4) ?? '',
    };
    const session = c.get('session');
    const selfOnly = session.role !== 'owner';
    const hidden = selfOnly ? session.userId : text(form['userId'], 64);
    const person = hidden === undefined || hidden === '' ? undefined : await personOf(hidden);
    const rerender = async (
      message: string,
      errors: NonNullable<Parameters<typeof tokenCreatePage>[0]['errors']> = {},
      status = 422,
    ): Promise<Response> =>
      htmlResponse(
        tokenCreatePage({
          ...frame(c, { kind: 'error', text: message }),
          person,
          values,
          errors,
          workspaces: await workspaceChoices(person?.id === session.userId),
          selfOnly,
        }),
        status,
      );
    const target =
      person !== undefined
        ? person
        : values.email === ''
          ? undefined
          : await storage.users.byEmail(values.email.toLowerCase());
    const space =
      values.workspace === '' ? undefined : await storage.workspaces.bySlug(values.workspace.toLowerCase());
    const days =
      values.days === '' ? undefined : /^\d{1,3}$/.test(values.days) ? Number(values.days) : Number.NaN;
    const badDays = days !== undefined && !(days >= 1 && days <= 365);
    if (target === undefined || space === undefined || values.name === '' || badDays)
      return rerender('The token was not created. Correct the fields marked below.', {
        email: target === undefined ? 'No person on this server has this email address.' : undefined,
        workspace:
          space !== undefined
            ? undefined
            : values.workspace === ''
              ? 'Choose a workspace.'
              : 'No workspace has this slug.',
        name: values.name === '' ? 'Enter a label of at most 100 characters.' : undefined,
        days: badDays ? 'Enter a whole number from 1 to 365, or leave it empty.' : undefined,
      });
    const ctx = await opContext(c);
    if (ctx === undefined) return kit.errorPage(403, 'Not allowed', 'Your role does not allow this.');
    // A token for someone else (owners only; the operation refuses anyone else) needs a recent sign-in.
    if (target.id !== ctx.actor.user.id && ctx.actor.user.role === 'owner') {
      const redo = stale(c);
      if (redo !== undefined) return redo;
    }
    try {
      const { record, text: secret } = await createToken(ctx, {
        kind: 'device',
        userId: target.id,
        workspaceId: space.id,
        name: values.name,
        ...(days === undefined ? {} : { expiresInDays: days }),
      });
      // The token is in this response only: never a redirect, a URL or a flash.
      return htmlResponse(
        tokenCreatedPage({ ...frame(c, flashFromQuery('created')), token: secret, name: record.name }),
      );
    } catch (e) {
      const err = toApiError(e, deps, ctx.requestId);
      if (err.status >= 400 && err.status < 500 && err.status !== 429)
        await recordRefusal(ctx, 'token.create', err);
      if (err.status === 403) return back(TOKENS, 'not_allowed');
      if (err.status === 409)
        return rerender(
          'This person already has the most live device tokens allowed. Revoke one first.',
          {},
          409,
        );
      if (err.status >= 400 && err.status < 500)
        return rerender('The token was not created. Correct the fields marked below.', tokenRefusal(err));
      return back(TOKENS, 'failed');
    }
  });

  app.get(`${TOKENS}/:id`, ...admin, async (c) => {
    const id = idOf(c);
    const ctx = await opContext(c);
    if (id === undefined || ctx === undefined) return notFoundPage();
    const t = await storage.tokens.get(id);
    if (t === undefined) return notFoundPage();
    const [row] = await tokenRows([t], ctx.now);
    if (row === undefined) return notFoundPage();
    return htmlResponse(
      tokenDetailPage({
        ...frame(c),
        token: row,
        canRevoke: t.kind === 'device' || ctx.actor.user.role === 'owner' || t.userId === ctx.actor.user.id,
      }),
    );
  });

  app.post(`${TOKENS}/:id/revoke`, ...change, async (c) => {
    const id = idOf(c);
    if (id === undefined) return notFoundPage();
    const here = `${TOKENS}/${id}`;
    const token = await storage.tokens.get(id);
    // An admin token is sensitive (re-authentication); a device token is not.
    if (token?.kind === 'admin') {
      const redo = stale(c);
      if (redo !== undefined) return redo;
    }
    if (!(await confirmed(c))) return back(here, 'confirm_needed');
    return perform(c, 'token.revoke', id, here, 'revoked', (ctx) => revokeToken(ctx, id));
  });
}
