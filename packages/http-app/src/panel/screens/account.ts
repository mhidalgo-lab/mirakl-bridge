// SPDX-License-Identifier: Apache-2.0
// Panel screens: account (ADR-0022, P4-06 and P4-07), open to every signed-in person. Everything here acts on the
// signed-in person only: ids that arrive in a path or a form are looked up under their own user id, so another
// person's token, key or grant is "not found" and nothing changes.
import {
  type AccountWorkspaceItem,
  accountPages,
  type ConnectView,
  clientSnippets,
  type DeviceItem,
  type FlashCode,
  flashFromQuery,
  flashLocation,
  type KeyItem,
  nextHref,
  type SessionItem,
  serverName,
  TOKEN_PLACEHOLDER,
} from '@mirakl-bridge/admin-ui';
import {
  cimdHost,
  DEFAULT_DEVICE_TOKEN_TTL_MS,
  hashToken,
  MAX_LIVE_DEVICE_TOKENS_PER_USER,
  newToken,
} from '@mirakl-bridge/auth';
import { newRequestId } from '@mirakl-bridge/core';
import type { NewAuditRecord, OAuthClientRecord, WorkspaceRecord } from '@mirakl-bridge/storage';
import type { Context, Hono } from 'hono';
import { ApiError, isStorageError } from '../../admin/errors.ts';
import { deletePersonalKey, storePersonalKey } from '../../admin/personal-keys.ts';
import { isSafeTokenName, takeDeviceTokenSlot } from '../../admin/tokens.ts';
import type { AppVariables } from '../../mcp.ts';
import { oauthServed } from '../../oauth/settings.ts';
import { parsePublicUrl } from '../../security.ts';
import { htmlResponse, redirectResponse } from '../http.ts';
import type { PanelGuards, PanelKit } from '../middleware.ts';

type App = Hono<{ Variables: AppVariables }>;
type Ctx = Context<{ Variables: AppVariables }>;

const PAGE_SIZE = 25;
const TOKEN_ID = /^tkn_[a-z2-7]{26}$/;
const WORKSPACE_ID = /^wsp_[a-z2-7]{26}$/;
const SLUG = /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/;

/** The fields of a urlencoded form that are text (a file part is ignored). */
async function formOf(c: Ctx): Promise<Record<string, string>> {
  const raw = await c.req.parseBody().catch(() => ({}) as Record<string, unknown>);
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw)) if (typeof v === 'string') out[k] = v;
  return out;
}

const confirmed = (form: Record<string, string>): boolean => form['confirm'] === 'yes';

export function registerAccountScreens(app: App, kit: PanelKit, g: PanelGuards): void {
  const { deps } = kit;
  const { storage, clock } = deps;
  const origin = parsePublicUrl(deps.config.publicUrl).origin;

  const who = (c: Ctx) => c.get('session');
  const view = (c: Ctx) => {
    const s = who(c);
    return {
      user: { name: s.name, role: s.role, csrf: s.csrf },
      flash: flashFromQuery(new URL(c.req.url).searchParams.get('flash')),
    };
  };
  /** The page request of a list: the fixed size and, when present, the `after` cursor. */
  const paging = (c: Ctx): { limit: number; after?: string } => {
    const v = new URL(c.req.url).searchParams.get('after');
    return { limit: PAGE_SIZE, ...(v === null || v === '' ? {} : { after: v }) };
  };
  const back = (path: string, code: FlashCode): Response => redirectResponse(flashLocation(path, code));
  const badCursor = (): Response => kit.errorPage(400, 'Page not found', 'That page link is not valid.');
  const notFound = (): Response => kit.errorPage(404, 'Not found', 'There is nothing here for you.');

  /** The person's own audit row (kind `admin`, like every change made in the panel; no token, a session instead). */
  const auditRow = (
    c: Ctx,
    action: string,
    requestId: string,
    extra: { targetId?: string; workspaceId?: string } = {},
    outcome: NewAuditRecord['outcome'] = 'ok',
    errorCode?: string,
  ): NewAuditRecord => ({
    at: clock.now(),
    kind: 'admin',
    action,
    outcome,
    userId: who(c).userId,
    requestId,
    ...(errorCode === undefined ? {} : { errorCode }),
    ...(extra.targetId === undefined ? {} : { targetId: extra.targetId }),
    ...(extra.workspaceId === undefined ? {} : { workspaceId: extra.workspaceId }),
  });

  /**
   * A `refused` row for an attempt on the account screens, at most one per person and action a minute (like the other
   * refusal rows, ADR-0017): a loop of refused attempts cannot fill the audit table. Best effort.
   */
  const refuse = async (c: Ctx, row: NewAuditRecord): Promise<void> => {
    try {
      const hit = await storage.limits.hit(`ra:acct:${row.action}:${who(c).userId}`, 1, 60_000, clock.now());
      if (hit.allowed) await storage.audit.append(row);
    } catch {
      // the refusal is not worth failing the answer
    }
  };

  /** The workspace of this slug, only when the signed-in person has a grant on it. */
  const myWorkspace = async (c: Ctx, slug: string) => {
    if (!SLUG.test(slug)) return undefined;
    const workspace = await storage.workspaces.bySlug(slug);
    if (workspace === undefined) return undefined;
    const grants = await storage.grants.list({ workspaceId: workspace.id, userId: who(c).userId, limit: 1 });
    const grant = grants.items[0];
    return grant === undefined ? undefined : { workspace, grant };
  };

  const connectView = (w: WorkspaceRecord, hasKey: boolean, canWrite = false): ConnectView => ({
    ...(canWrite ? { canWrite: true } : {}),
    slug: w.slug,
    name: w.name,
    mode: w.mode,
    role: w.role,
    mcpUrl: `${origin}/w/${w.slug}/mcp`,
    needsKey: w.mode === 'personal' && !hasKey,
  });

  // ---- /account ---------------------------------------------------------------------------------------------

  app.get('/account', g.requireSession, async (c) => {
    let page: Awaited<ReturnType<typeof storage.account.workspaces>>;
    try {
      page = await storage.account.workspaces(who(c).userId, paging(c));
    } catch (e) {
      if (isStorageError(e) && e.code === 'invalid') return badCursor();
      throw e;
    }
    const items: AccountWorkspaceItem[] = page.items.map((r) => ({
      slug: r.workspace.slug,
      name: r.workspace.name,
      mode: r.workspace.mode,
      role: r.workspace.role,
      ...(r.workspace.mode === 'personal' ? { hasKey: r.credential !== undefined } : {}),
    }));
    return htmlResponse(accountPages.home({ ...view(c), items, next: nextHref('/account', {}, page.next) }));
  });

  // ---- /account/connect/<slug> -----------------------------------------------------------------------------

  app.get('/account/connect/:slug', g.requireSession, async (c) => {
    const found = await myWorkspace(c, c.req.param('slug'));
    if (found === undefined) return notFound();
    const v = connectView(found.workspace, found.grant.credentialId !== undefined, found.grant.writes);
    return htmlResponse(
      accountPages.connect({
        ...view(c),
        view: v,
        snippets: clientSnippets({ name: serverName(v.slug), url: v.mcpUrl, token: TOKEN_PLACEHOLDER }),
        oauthEnabled: oauthServed(deps.config),
      }),
    );
  });

  // The new token is shown by this POST's own response and never redirected (no Post/Redirect/Get here): a redirect
  // would have to carry the token in a URL, which lands in history, logs and Referer headers. The page is `no-store`
  // (panel headers), so a reload re-asks the browser to post again, and the form's CSRF token is per session.
  app.post('/account/connect/:slug', g.requireSession, g.requireCsrf, async (c) => {
    const slug = c.req.param('slug');
    const here = `/account/connect/${encodeURIComponent(slug)}`;
    const found = await myWorkspace(c, slug);
    if (found === undefined) return notFound();
    const { workspace, grant } = found;
    if (workspace.mode === 'personal' && grant.credentialId === undefined) return back(here, 'key_needed');
    const form = await formOf(c);
    const name = (form['name'] ?? '').trim();
    if (name.length === 0 || name.length > 100 || !isSafeTokenName(name)) return back(here, 'invalid');

    const s = who(c);
    const now = clock.now();
    const requestId = newRequestId(deps.random);
    // A token may write only when asked for and the grant allows it (ADR-0024); a forged box on a grant without
    // writes is refused, not ignored.
    const writes = form['writes'] !== undefined && form['writes'] !== '';
    if (writes && !grant.writes) return back(here, 'invalid');
    const text = newToken('device', deps.random);
    const expiresAt = now + DEFAULT_DEVICE_TOKEN_TTL_MS;
    try {
      await takeDeviceTokenSlot(storage, s.userId, now);
    } catch (e) {
      if (e instanceof ApiError && e.status === 429) return back(here, 'rate_limited');
      throw e;
    }
    try {
      // The admin API's path: same storage call, same cap of live tokens, enforced inside the insert.
      await storage.tokens.create(
        {
          kind: 'device',
          userId: s.userId,
          workspaceId: workspace.id,
          name,
          hash: await hashToken(text),
          expiresAt,
          ...(writes ? { writes: true } : {}),
        },
        now,
        {
          audit: auditRow(c, writes ? 'token.create_writes' : 'token.create', requestId, {
            workspaceId: workspace.id,
          }),
          maxLive: MAX_LIVE_DEVICE_TOKENS_PER_USER,
        },
      );
    } catch (e) {
      if (isStorageError(e) && e.code === 'conflict') return back(here, 'token_limit');
      throw e;
    }
    const v = connectView(workspace, true, grant.writes);
    return htmlResponse(
      accountPages.connect({
        user: { name: s.name, role: s.role, csrf: s.csrf },
        view: v,
        snippets: clientSnippets({ name: serverName(v.slug), url: v.mcpUrl, token: text }),
        created: { token: text, name, expiresAt },
        oauthEnabled: oauthServed(deps.config),
      }),
    );
  });

  // ---- /account/devices ------------------------------------------------------------------------------------

  app.get('/account/devices', g.requireSession, async (c) => {
    const now = clock.now();
    let page: Awaited<ReturnType<typeof storage.tokens.list>>;
    try {
      page = await storage.tokens.list({ userId: who(c).userId, kind: 'device', ...paging(c) });
    } catch (e) {
      if (isStorageError(e) && e.code === 'invalid') return badCursor();
      throw e;
    }
    const names = new Map<string, string>();
    for (const t of page.items) {
      if (t.workspaceId === undefined || names.has(t.workspaceId)) continue;
      names.set(t.workspaceId, (await storage.workspaces.get(t.workspaceId))?.name ?? '(deleted workspace)');
    }
    // The apps behind OAuth devices: one read per distinct app on this page (at most one page of devices), not per row.
    const clients = new Map<string, OAuthClientRecord | undefined>();
    const clientIds = [
      ...new Set(page.items.flatMap((t) => (t.oauthClientId === undefined ? [] : [t.oauthClientId]))),
    ];
    await Promise.all(
      clientIds.map(async (id) => {
        clients.set(id, await storage.oauth.clients.get(id));
      }),
    );
    const oauthOf = (t: (typeof page.items)[number]): DeviceItem['oauth'] => {
      if (t.oauthClientId === undefined) return undefined;
      const client = clients.get(t.oauthClientId);
      const verifiedHost = client?.kind === 'cimd' ? cimdHost(client.clientId) : undefined;
      return {
        ...(client?.name === undefined ? {} : { clientName: client.name }),
        ...(verifiedHost === undefined ? {} : { verifiedHost }),
        kind: client?.kind ?? 'dcr',
      };
    };
    const items: DeviceItem[] = page.items.map((t) => ({
      ...(t.oauthClientId === undefined ? {} : { oauth: oauthOf(t) as NonNullable<DeviceItem['oauth']> }),
      id: t.id,
      name: t.name,
      workspaceName: (t.workspaceId === undefined ? undefined : names.get(t.workspaceId)) ?? '',
      createdAt: t.createdAt,
      lastUsedAt: t.lastUsedAt,
      expiresAt: t.expiresAt,
      revoked: t.revokedAt !== undefined,
      ...(t.writes ? { writes: true } : {}),
      expired: t.expiresAt !== undefined && t.expiresAt <= now,
    }));
    return htmlResponse(
      accountPages.devices({ ...view(c), items, next: nextHref('/account/devices', {}, page.next) }),
    );
  });

  app.post('/account/devices/:id/revoke', g.requireSession, g.requireCsrf, async (c) => {
    const id = c.req.param('id');
    const form = await formOf(c);
    if (!confirmed(form)) return back('/account/devices', 'confirm_needed');
    const token = TOKEN_ID.test(id) ? await storage.tokens.get(id) : undefined;
    const requestId = newRequestId(deps.random);
    if (token === undefined) return back('/account/devices', 'not_found');
    if (token.userId !== who(c).userId || token.kind !== 'device') {
      // Someone else's token (or an admin token): refused, nothing changes, and the attempt leaves a row.
      await refuse(
        c,
        auditRow(c, 'token.revoke', requestId, { targetId: token.id }, 'refused', 'MB_NOT_FOUND'),
      );
      return back('/account/devices', 'not_found');
    }
    await storage.tokens.revoke(token.id, clock.now(), {
      audit: auditRow(c, 'token.revoke', requestId, {
        targetId: token.id,
        ...(token.workspaceId === undefined ? {} : { workspaceId: token.workspaceId }),
      }),
    });
    return back('/account/devices', 'revoked');
  });

  // ---- /account/keys ---------------------------------------------------------------------------------------

  app.get('/account/keys', g.requireSession, async (c) => {
    let page: Awaited<ReturnType<typeof storage.account.workspaces>>;
    try {
      page = await storage.account.workspaces(who(c).userId, { personalOnly: true, ...paging(c) });
    } catch (e) {
      if (isStorageError(e) && e.code === 'invalid') return badCursor();
      throw e;
    }
    const items: KeyItem[] = page.items.map((r) => ({
      workspaceId: r.workspace.id,
      workspaceName: r.workspace.name,
      role: r.workspace.role,
      ...(r.credential === undefined
        ? {}
        : {
            key: {
              hint: r.credential.hint,
              status: r.credential.validation?.status ?? 'unchecked',
              checkedAt: r.credential.validation?.checkedAt,
              createdAt: r.credential.createdAt,
            },
          }),
    }));
    return htmlResponse(
      accountPages.keys({ ...view(c), items, next: nextHref('/account/keys', {}, page.next) }),
    );
  });

  const keyFailure = (e: unknown): FlashCode => {
    if (e instanceof ApiError) {
      if (e.status === 404) return 'not_found';
      if (e.status === 409) return 'key_limit';
      if (e.code === 'MB_UPSTREAM_AUTH' || e.code === 'MB_ROLE_UNSUPPORTED') return 'key_refused';
      if (e.status === 422) return 'invalid';
      if (e.status === 429 || e.status === 503) return 'unavailable';
    }
    if (isStorageError(e)) return e.code === 'conflict' ? 'key_limit' : 'invalid';
    return 'failed';
  };

  app.post('/account/keys', g.requireSession, g.requireCsrf, g.requireRecentAuth, async (c) => {
    const form = await formOf(c);
    const workspaceId = form['workspace'] ?? '';
    if (!WORKSPACE_ID.test(workspaceId)) return back('/account/keys', 'not_found');
    const secret = form[`secret-${workspaceId}`] ?? '';
    if (secret.length < 8 || secret.length > 2048 || /\s/.test(secret))
      return back('/account/keys', 'invalid');
    const requestId = newRequestId(deps.random);
    const userId = who(c).userId;
    // Only a workspace the person holds a grant on exists for them; any other id is "not found", whoever owns it.
    if ((await storage.grants.list({ workspaceId, userId, limit: 1 })).items.length === 0)
      return back('/account/keys', 'not_found');
    try {
      await storePersonalKey(
        { deps, services: kit.services, requestId, now: clock.now() },
        { workspaceId, userId, secret },
        (extra) => auditRow(c, 'personal-key.set', requestId, extra),
      );
    } catch (e) {
      const code = keyFailure(e);
      if (e instanceof ApiError && e.status >= 400 && e.status < 500)
        await refuse(c, auditRow(c, 'personal-key.set', requestId, { workspaceId }, 'refused', e.code));
      else deps.logger.error('personal key could not be stored', { requestId, code });
      return back('/account/keys', code);
    }
    return back('/account/keys', 'saved');
  });

  app.post('/account/keys/delete', g.requireSession, g.requireCsrf, g.requireRecentAuth, async (c) => {
    const form = await formOf(c);
    if (!confirmed(form)) return back('/account/keys', 'confirm_needed');
    const workspaceId = form['workspace'] ?? '';
    if (!WORKSPACE_ID.test(workspaceId)) return back('/account/keys', 'not_found');
    const requestId = newRequestId(deps.random);
    if ((await storage.grants.list({ workspaceId, userId: who(c).userId, limit: 1 })).items.length === 0)
      return back('/account/keys', 'not_found');
    try {
      await deletePersonalKey(
        { deps, services: kit.services, requestId, now: clock.now() },
        { workspaceId, userId: who(c).userId },
        (extra) => auditRow(c, 'personal-key.delete', requestId, extra),
      );
    } catch (e) {
      return back('/account/keys', keyFailure(e));
    }
    return back('/account/keys', 'deleted');
  });

  // ---- /account/sessions -----------------------------------------------------------------------------------

  app.get('/account/sessions', g.requireSession, async (c) => {
    let page: Awaited<ReturnType<typeof storage.sessions.listForUser>>;
    try {
      page = await storage.sessions.listForUser(who(c).userId, paging(c));
    } catch (e) {
      if (isStorageError(e) && e.code === 'invalid') return badCursor();
      throw e;
    }
    const items: SessionItem[] = page.items.map((s) => ({
      id: s.id,
      provider: s.provider,
      createdAt: s.createdAt,
      lastSeenAt: s.lastSeenAt,
      current: s.id === who(c).sessionId,
    }));
    return htmlResponse(
      accountPages.sessions({ ...view(c), items, next: nextHref('/account/sessions', {}, page.next) }),
    );
  });

  app.post('/account/sessions/end-others', g.requireSession, g.requireCsrf, async (c) => {
    const form = await formOf(c);
    if (!confirmed(form)) return back('/account/sessions', 'confirm_needed');
    const requestId = newRequestId(deps.random);
    await storage.sessions.deleteOthersForUser(who(c).userId, who(c).sessionId, {
      audit: auditRow(c, 'session.revoke', requestId),
    });
    return back('/account/sessions', 'own_sessions_ended');
  });
}
