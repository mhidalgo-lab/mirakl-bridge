// SPDX-License-Identifier: Apache-2.0
// Connected apps (ADR-0023, P5-07): the OAuth clients, the owner's DCR switch and the refusals of the last day. The
// admin API and the panel call the same operations: one role check, one validation and one audit row per change.
import { cimdHost } from '@mirakl-bridge/auth';
import type { OAuthClientRecord, OAuthClientView, Page, PageRequest } from '@mirakl-bridge/storage';
import { DCR_SETTING_KEY, dcrEnabled, OAuthAudit, oauthServed } from '../oauth/settings.ts';
import { listBody, pageRequest, type Router } from './api.ts';
import { conflict, notFound } from './errors.ts';
import { type OpContext, opAudit } from './ops.ts';
import { OAuthSettingsPatch, PageQuery } from './schemas.ts';

const DAY_MS = 86_400_000;
/** Most audit rows one refusal count reads per action, and the index entries it may examine. */
const REFUSALS_LIMIT = 500;
const REFUSALS_SCAN_CAP = 2000;

/** What the API shows of a client: never the secret hash. */
export type OAuthClientApiView = Omit<OAuthClientRecord, 'secretHash'> & {
  /** CIMD: the host of the document address, which is what was verified. */
  readonly verifiedHost?: string;
  readonly liveDevices?: number;
};

export function oauthClientView(c: OAuthClientRecord | OAuthClientView): OAuthClientApiView {
  const { secretHash: _secretHash, ...rest } = c as OAuthClientView;
  const host = c.kind === 'cimd' ? cimdHost(c.clientId) : undefined;
  return { ...rest, ...(host === undefined ? {} : { verifiedHost: host }) };
}

export interface OAuthSettingsView {
  readonly dcr: boolean;
  readonly served: boolean;
  readonly clientHosts: readonly string[];
}

export interface RefusalCount {
  readonly action: string;
  readonly errorCode: string;
  readonly count: number;
}

// ---- shared operations -----------------------------------------------------------------------------------------

/** The clients, newest first, keyset paged, with their live devices. */
export function listClients(ctx: OpContext, page: PageRequest = {}): Promise<Page<OAuthClientView>> {
  return ctx.deps.storage.oauth.clients.list(page, ctx.now);
}

/** Disables a client; the storage revokes its live devices in the same batch as the audit row. */
export async function disableClient(ctx: OpContext, id: string): Promise<OAuthClientRecord> {
  const { storage } = ctx.deps;
  if ((await storage.oauth.clients.get(id)) === undefined) throw notFound('app');
  const done = await storage.oauth.clients.disable(id, ctx.now, {
    audit: opAudit(ctx, OAuthAudit.clientDisable, { targetId: id }),
  });
  if (!done) throw conflict('This app is already disabled.', 'Nothing to do.');
  return (await storage.oauth.clients.get(id)) as OAuthClientRecord;
}

export async function enableClient(ctx: OpContext, id: string): Promise<OAuthClientRecord> {
  const { storage } = ctx.deps;
  if ((await storage.oauth.clients.get(id)) === undefined) throw notFound('app');
  const done = await storage.oauth.clients.enable(id, {
    audit: opAudit(ctx, OAuthAudit.clientEnable, { targetId: id }),
  });
  if (!done) throw conflict('This app is already enabled.', 'Nothing to do.');
  return (await storage.oauth.clients.get(id)) as OAuthClientRecord;
}

export async function getOAuthSettings(ctx: OpContext): Promise<OAuthSettingsView> {
  return {
    dcr: await dcrEnabled(ctx.deps.storage),
    served: oauthServed(ctx.deps.config),
    clientHosts: ctx.deps.config.oauth?.clientHosts ?? [],
  };
}

/** Owner only: turns dynamic client registration on or off, with its audit row in the same batch. */
export async function setDcr(ctx: OpContext, on: boolean): Promise<OAuthSettingsView> {
  ctx.requireOwner('turn self-registered apps on or off');
  await ctx.deps.storage.settings.set(DCR_SETTING_KEY, on ? 'on' : 'off', {
    audit: opAudit(ctx, OAuthAudit.dcrSet),
  });
  return getOAuthSettings(ctx);
}

/**
 * Refusals of the last 24 hours: `oauth.refused` and `oauth.replay` rows of kind `auth`, counted by action and our own
 * error code. Two bounded searches (at most 500 rows and 2000 index entries each); `capped` says the day held more.
 */
export async function refusalCounts(ctx: OpContext): Promise<{ items: RefusalCount[]; capped: boolean }> {
  const counts = new Map<string, RefusalCount>();
  let capped = false;
  for (const action of [OAuthAudit.refused, OAuthAudit.replay]) {
    const page = await ctx.deps.storage.audit.search({
      from: ctx.now - DAY_MS,
      to: ctx.now + 1,
      kind: 'auth',
      action,
      limit: REFUSALS_LIMIT,
      scanCap: REFUSALS_SCAN_CAP,
    });
    if (page.next !== undefined) capped = true;
    for (const row of page.items) {
      const errorCode = row.errorCode ?? 'none';
      const key = `${action}\u0000${errorCode}`;
      const have = counts.get(key);
      counts.set(key, { action, errorCode, count: (have?.count ?? 0) + 1 });
    }
  }
  const items = [...counts.values()].sort(
    (a, b) => b.count - a.count || a.action.localeCompare(b.action) || a.errorCode.localeCompare(b.errorCode),
  );
  return { items, capped };
}

// ---- routes ------------------------------------------------------------------------------------------------------

export function oauthRoutes(r: Router): void {
  r.route('GET', '/oauth/clients', {}, async (q) => {
    const page = await listClients(q, pageRequest(q.query(PageQuery)));
    return { body: listBody(page, oauthClientView) };
  });

  r.route('POST', '/oauth/clients/:id/disable', { action: OAuthAudit.clientDisable }, async (q) => ({
    body: oauthClientView(await disableClient(q, q.id('app'))),
  }));

  r.route('POST', '/oauth/clients/:id/enable', { action: OAuthAudit.clientEnable }, async (q) => ({
    body: oauthClientView(await enableClient(q, q.id('app'))),
  }));

  r.route('GET', '/oauth/settings', {}, async (q) => ({ body: await getOAuthSettings(q) }));

  r.route('PUT', '/oauth/settings', { action: OAuthAudit.dcrSet, ownerOnly: true }, async (q) => {
    const body = await q.body(OAuthSettingsPatch);
    return { body: await setDcr(q, body.dcr) };
  });
}
