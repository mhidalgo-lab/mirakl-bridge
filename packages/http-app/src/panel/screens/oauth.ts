// SPDX-License-Identifier: Apache-2.0
// Panel screen: connected apps (ADR-0023, P5-07). Owners and admins see the OAuth clients, disable and enable them
// (recent sign-in, CSRF, and for disabling the confirm box) and, owners only, switch DCR. Every change goes through the
// shared operations of `admin/oauth.ts`, the ones the admin API calls; a refusal leaves the `refused` audit row.
import {
  CONFIRM_FIELD,
  type FlashCode,
  type FlashMessage,
  flashFromQuery,
  flashLocation,
  type OAuthClientRow,
  oauthAdminPage,
} from '@mirakl-bridge/admin-ui';
import { cimdHost, redirectTarget } from '@mirakl-bridge/auth';
import type { OAuthClientView } from '@mirakl-bridge/storage';
import type { Context, Hono } from 'hono';
import { toApiError } from '../../admin/api.ts';
import { isStorageError } from '../../admin/errors.ts';
import {
  disableClient,
  enableClient,
  getOAuthSettings,
  listClients,
  refusalCounts,
  setDcr,
} from '../../admin/oauth.ts';
import { makeOpContext, type OpContext, recordRefusal } from '../../admin/ops.ts';
import { IdParam } from '../../admin/schemas.ts';
import type { AppVariables } from '../../mcp.ts';
import { OAuthAudit } from '../../oauth/settings.ts';
import { htmlResponse, redirectResponse } from '../http.ts';
import { type PanelGuards, type PanelKit, requestIdOf } from '../middleware.ts';

type C = Context<{ Variables: AppVariables }>;

const PAGE_SIZE = 25;
const OAUTH = '/admin/oauth';

const NOT_SERVED: FlashMessage = {
  kind: 'info',
  text: 'OAuth is not served on this server (it is off, or no sign-in provider is enabled). Apps that connected earlier are listed below; self-registration cannot be changed.',
};

function flashOf(status: number): FlashCode {
  switch (status) {
    case 403:
      return 'not_allowed';
    case 404:
      return 'not_found';
    case 409:
      return 'conflict';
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

/** The row the screen shows: hosts only, never a full redirect address and never the secret. */
function clientRow(c: OAuthClientView): OAuthClientRow {
  const verifiedHost = c.kind === 'cimd' ? cimdHost(c.clientId) : undefined;
  const hosts = [...new Set(c.redirectUris.map((u) => redirectTarget(u).label))];
  return {
    id: c.id,
    kind: c.kind,
    ...(c.name === undefined ? {} : { name: c.name }),
    ...(verifiedHost === undefined ? {} : { verifiedHost }),
    redirectHosts: hosts,
    liveDevices: c.liveDevices,
    ...(c.lastUsedAt === undefined ? {} : { lastUsedAt: c.lastUsedAt }),
    createdAt: c.createdAt,
    ...(c.disabledAt === undefined ? {} : { disabledAt: c.disabledAt }),
  };
}

export function registerOAuthScreens(
  app: Hono<{ Variables: AppVariables }>,
  kit: PanelKit,
  g: PanelGuards,
): void {
  const { deps } = kit;
  const { storage } = deps;
  const admin = [g.requireSession, g.requireRole('admin')] as const;
  const sensitive = [...admin, g.requireCsrf, g.requireRecentAuth] as const;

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
  const back = (code: FlashCode): Response => redirectResponse(flashLocation(OAUTH, code));
  const form = async (c: C): Promise<Record<string, unknown>> =>
    (await c.req.parseBody().catch(() => ({}))) as Record<string, unknown>;

  async function perform(
    c: C,
    action: string,
    targetId: string | undefined,
    ok: FlashCode,
    run: (ctx: OpContext) => Promise<unknown>,
  ): Promise<Response> {
    const ctx = await opContext(c);
    if (ctx === undefined) return kit.errorPage(403, 'Not allowed', 'Your role does not allow this.');
    try {
      await run(ctx);
      return back(ok);
    } catch (e) {
      const err = toApiError(e, deps, ctx.requestId);
      if (err.status >= 400 && err.status < 500 && err.status !== 429)
        await recordRefusal(ctx, action, err, targetId);
      return back(flashOf(err.status));
    }
  }

  app.get(OAUTH, ...admin, async (c) => {
    const ctx = await opContext(c);
    if (ctx === undefined) return kit.errorPage(403, 'Not allowed', 'Your role does not allow this.');
    const s = c.get('session');
    const after = c.req.query('after');
    let page: Awaited<ReturnType<typeof listClients>>;
    try {
      page = await listClients(ctx, {
        limit: PAGE_SIZE,
        ...(after === undefined || after === '' ? {} : { after }),
      });
    } catch (e) {
      if (isStorageError(e) && e.code === 'invalid') return back('invalid');
      throw e;
    }
    const settings = await getOAuthSettings(ctx);
    const refusals = await refusalCounts(ctx);
    const flash = flashFromQuery(c.req.query('flash')) ?? (settings.served ? null : NOT_SERVED);
    return htmlResponse(
      oauthAdminPage({
        user: { name: s.name, role: s.role, csrf: s.csrf },
        flash,
        clients: page.items.map(clientRow),
        ...(page.next === undefined ? {} : { next: page.next }),
        dcr: { on: settings.dcr, canChange: ctx.isOwner && settings.served },
        refusals: refusals.items.map((r) => ({
          action: r.errorCode === 'none' ? r.action : `${r.action} (${r.errorCode})`,
          count: r.count,
        })),
        clientHostsAllowlist: settings.clientHosts,
      }),
    );
  });

  const clientId = (c: C): string | undefined => {
    const parsed = IdParam.safeParse(c.req.param('id'));
    return parsed.success ? parsed.data : undefined;
  };

  app.post(`${OAUTH}/clients/:id/disable`, ...sensitive, async (c) => {
    if ((await form(c))[CONFIRM_FIELD] !== 'yes') return back('confirm_needed');
    const id = clientId(c);
    if (id === undefined) return back('not_found');
    return perform(c, OAuthAudit.clientDisable, id, 'disabled', (ctx) => disableClient(ctx, id));
  });

  app.post(`${OAUTH}/clients/:id/enable`, ...sensitive, async (c) => {
    const id = clientId(c);
    if (id === undefined) return back('not_found');
    return perform(c, OAuthAudit.clientEnable, id, 'enabled', (ctx) => enableClient(ctx, id));
  });

  app.post(`${OAUTH}/dcr`, ...sensitive, async (c) => {
    const v = (await form(c))['dcr'];
    if (v !== 'on' && v !== 'off') return back('invalid');
    return perform(c, OAuthAudit.dcrSet, undefined, 'saved', (ctx) => setDcr(ctx, v === 'on'));
  });
}
