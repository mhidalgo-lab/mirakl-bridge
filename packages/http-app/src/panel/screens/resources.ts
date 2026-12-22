// SPDX-License-Identifier: Apache-2.0
// Panel screens: resources (ADR-0022, P4-04): instances, credentials, workspaces and grants. Every change goes through
// the shared operations of `../../admin/` (one role check, one validation, one audit row, the same as the admin API);
// this file only reads forms, calls them, and turns the outcome into a fixed flash sentence. Nothing here shows or logs a
// secret: a credential's secret lives in one local variable of its POST handler and is never put back in a page.

import {
  CONFIRM_FIELD,
  type FlashCode,
  flashFromQuery,
  flashLocation,
  nextHref,
  quotaPages,
  resources,
} from '@mirakl-bridge/admin-ui';
import { isRecentAuth } from '@mirakl-bridge/auth';
import { ErrorCode, TOOL_GROUPS } from '@mirakl-bridge/core';
import type {
  CredentialRecord,
  GrantRecord,
  InstanceRecord,
  UserRecord,
  WorkspaceRecord,
} from '@mirakl-bridge/storage';
import { QUOTA_FIELDS } from '@mirakl-bridge/storage';
import type { Context, Hono } from 'hono';
import type { z } from 'zod';
import {
  createCredential,
  deleteCredential,
  replaceSecret,
  validateCredential,
} from '../../admin/credentials.ts';
import { ApiError, fromStorage, fromZod, isStorageError } from '../../admin/errors.ts';
import { createInstance, deleteInstance } from '../../admin/instances.ts';
import { makeOpContext, type OpContext } from '../../admin/ops.ts';
import {
  CredentialCreate,
  GrantCreate,
  GrantPatch,
  IdParam,
  InstanceCreate,
  PanelWorkspaceCreate,
  SecretReplace,
  WorkspacePatch,
} from '../../admin/schemas.ts';
import { workspaceUsage } from '../../admin/usage.ts';
import {
  createGrant,
  createWorkspace,
  deleteGrant,
  deleteWorkspace,
  listWorkspaceShops,
  updateGrant,
  updateWorkspace,
} from '../../admin/workspaces.ts';
import type { AppVariables } from '../../mcp.ts';
import { parsePublicUrl } from '../../security.ts';
import type { PanelSession } from '../context.ts';
import { htmlResponse, redirectResponse } from '../http.ts';
import { type PanelGuards, type PanelKit, requestIdOf } from '../middleware.ts';

type C = Context<{ Variables: AppVariables }>;
type Form = Record<string, string | File | (string | File)[]>;

/** Rows per page of every list on these screens: fixed, so a page costs the same whatever the totals are. */
const PAGE = 25;
/** The most instances or shared credentials a select shows (a bounded first page, never everything). */
const CHOICES = 100;
const GROUPS: readonly string[] = TOOL_GROUPS.filter((g) => g !== 'writes');

// ---------------------------------------------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------------------------------------------

const asText = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);

/** A form field as text; an empty field is absent. */
function field(form: Form, name: string): string | undefined {
  const v = asText(form[name]);
  return v === undefined || v.trim() === '' ? undefined : v;
}

function fields(form: Form, name: string): string[] {
  const v = form[name];
  const list = Array.isArray(v) ? v : v === undefined ? [] : [v];
  return list.filter((x): x is string => typeof x === 'string');
}

const flagged = (form: Form, name: string): boolean => form[name] !== undefined;

const confirmed = (form: Form): boolean => asText(form[CONFIRM_FIELD]) === 'yes';

const idParam = (c: C, name: string): string | undefined => {
  const parsed = IdParam.safeParse(c.req.param(name));
  return parsed.success ? parsed.data : undefined;
};

function parse<S extends z.ZodType>(schema: S, value: unknown): z.output<S> {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw fromZod(parsed.error);
  return parsed.data;
}

const pick = <T extends object>(o: T): T =>
  Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;

/** The shop ids of a grant form: ticked boxes plus typed ids, deduplicated. Anything that is not a whole number is refused. */
function shopIdsOf(form: Form): number[] {
  const typed = (asText(form['otherShops']) ?? '').split(/[\s,]+/).filter((t) => t !== '');
  const all = [...fields(form, 'shops'), ...typed];
  const out = new Set<number>();
  for (const t of all) {
    if (!/^\d{1,16}$/.test(t))
      throw new ApiError(422, ErrorCode.InputInvalid, 'shopIds: must be whole numbers');
    out.add(Number(t));
  }
  return [...out];
}

/** The fixed sentence for a refused operation. Never the error's own text. */
function flashFor(e: ApiError): FlashCode {
  if (e.status === 403) return 'not_allowed';
  if (e.status === 404) return 'not_found';
  if (e.status === 409) return 'conflict';
  if (e.status === 429) return 'rate_limited';
  if (e.code === ErrorCode.RoleUnsupported) return 'credential_mismatch';
  if (e.code === ErrorCode.UpstreamAuth) return 'credential_rejected';
  if (e.status === 422 || e.status === 400) {
    if (e.message.startsWith('apiBase:')) return 'instance_url_refused';
    if (e.message.startsWith('mode: pass-through')) return 'pass_through_off';
    return 'invalid';
  }
  return 'failed';
}

type Outcome<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly code: FlashCode };

export function registerResourcesScreens(
  app: Hono<{ Variables: AppVariables }>,
  kit: PanelKit,
  g: PanelGuards,
): void {
  const { deps } = kit;
  const { storage } = deps;
  const pub = parsePublicUrl(deps.config.publicUrl);
  const view = resources;

  const get = (path: string, handler: (c: C, s: PanelSession) => Promise<Response>, owner = false): void => {
    if (owner)
      app.get(path, g.requireSession, g.requireRole('owner'), g.requireRecentAuth, (c) =>
        handler(c, c.get('session')),
      );
    else app.get(path, g.requireSession, g.requireRole('admin'), (c) => handler(c, c.get('session')));
  };
  /** `reauth`: the sign-in must be recent (sensitive actions). Owner-only actions refuse admins in the operation. */
  const post = (
    path: string,
    reauth: boolean,
    handler: (c: C, s: PanelSession) => Promise<Response>,
  ): void => {
    if (reauth)
      app.post(path, g.requireSession, g.requireRole('admin'), g.requireCsrf, g.requireRecentAuth, (c) =>
        handler(c, c.get('session')),
      );
    else
      app.post(path, g.requireSession, g.requireRole('admin'), g.requireCsrf, (c) =>
        handler(c, c.get('session')),
      );
  };

  const notFoundPage = (): Response =>
    kit.errorPage(404, 'Not found', 'That item does not exist or is not shown here.');
  const flashOf = (c: C) => flashFromQuery(new URL(c.req.url).searchParams.get('flash'));
  const go = (path: string, code: FlashCode): Response => redirectResponse(flashLocation(path, code));
  const userOf = (s: PanelSession) => ({ name: s.name, role: s.role, csrf: s.csrf });
  const page = (html: string): Response => htmlResponse(html);

  /** The shared operations' context for a signed-in person: their audit rows carry the user, no token. */
  function opFor(s: PanelSession, action: string): OpContext {
    return makeOpContext({
      deps,
      services: kit.services,
      user: { id: s.userId, role: s.role },
      now: deps.clock.now(),
      requestId: requestIdOf(deps),
      action,
    });
  }

  /** Runs an operation; a refusal becomes a fixed flash code and, like the API's, leaves a `refused` audit row. */
  async function run<T>(
    s: PanelSession,
    action: string,
    targetId: string | undefined,
    fn: (q: OpContext) => Promise<T>,
  ): Promise<Outcome<T>> {
    const q = opFor(s, action);
    try {
      const value = await fn(q);
      deps.logger.info('panel request', { requestId: q.requestId, action, status: 200 });
      return { ok: true, value };
    } catch (raw) {
      const e = raw instanceof ApiError ? raw : isStorageError(raw) ? fromStorage(raw) : undefined;
      if (e === undefined) {
        deps.logger.error('panel request failed', {
          requestId: q.requestId,
          action,
          error: raw instanceof Error ? raw.name : 'unknown',
        });
        return { ok: false, code: 'failed' };
      }
      if (e.status >= 400 && e.status < 500 && e.status !== 429) {
        try {
          await storage.audit.append({
            at: q.now,
            kind: 'admin',
            action,
            outcome: 'refused',
            userId: s.userId,
            requestId: q.requestId,
            errorCode: e.code,
            ...(targetId === undefined ? {} : { targetId }),
          });
        } catch {
          deps.logger.warn('panel refusal could not be audited', { requestId: q.requestId });
        }
      }
      deps.logger.info('panel request refused', {
        requestId: q.requestId,
        action,
        status: e.status,
        code: e.code,
      });
      return { ok: false, code: flashFor(e) };
    }
  }

  /** Where a sensitive change goes through sign-in again first (only the sign-in age matters, not the form). */
  const staleLogin = (s: PanelSession, back: string): Response | undefined =>
    isRecentAuth(s.authenticatedAt, deps.clock.now())
      ? undefined
      : redirectResponse(`/auth/reauth?return=${encodeURIComponent(back)}`);

  async function form(c: C): Promise<Form> {
    return (await c.req.parseBody({ all: true }).catch(() => ({}))) as Form;
  }

  /** The `after` cursor of a list page, or undefined. */
  const cursorOf = (c: C): string | undefined => {
    const v = new URL(c.req.url).searchParams.get('after');
    return v === null || v === '' || v.length > 512 ? undefined : v;
  };

  /** Runs a list query; a cursor storage does not accept sends the person back to the top of the list. */
  async function paged<T>(
    c: C,
    path: string,
    q: (after: string | undefined) => Promise<T>,
  ): Promise<T | Response> {
    try {
      return await q(cursorOf(c));
    } catch (e) {
      if (isStorageError(e) && e.code === 'invalid') return redirectResponse(path);
      throw e;
    }
  }

  // ---- views -----------------------------------------------------------------------------------------------

  const instanceRow = (i: InstanceRecord) => ({
    id: i.id,
    name: i.name,
    apiBase: i.apiBase,
    tokenUrl: i.tokenUrl,
    createdAt: i.createdAt,
  });

  /** The first page of instances as a name lookup and a choice list (bounded, one query). */
  async function instanceChoices() {
    const items = (await storage.instances.list({ limit: CHOICES })).items;
    return { items, names: new Map(items.map((i) => [i.id, i.name])) };
  }

  const credentialRow = (c: CredentialRecord, names: ReadonlyMap<string, string>) => ({
    id: c.id,
    instanceId: c.instanceId,
    instanceName: names.get(c.instanceId),
    name: c.name,
    role: c.role,
    authKind: c.authKind,
    hint: c.hint,
    clientId: c.clientId,
    shopId: c.shopId,
    validation:
      c.validation === undefined
        ? undefined
        : {
            status: c.validation.status,
            checkedAt: c.validation.checkedAt,
            detectedRole: c.validation.detectedRole,
            shopId: c.validation.shopId,
            errorCode: c.validation.errorCode,
          },
    createdAt: c.createdAt,
  });

  const workspaceRow = (w: WorkspaceRecord, names: ReadonlyMap<string, string>, credentialName?: string) => ({
    id: w.id,
    slug: w.slug,
    name: w.name,
    mode: w.mode,
    instanceId: w.instanceId,
    instanceName: names.get(w.instanceId),
    credentialId: w.credentialId,
    credentialName,
    role: w.role,
    groups: w.groups,
    customerData: w.customerData,
    accounting: w.accounting,
    writes: w.writes,
    writesExperimental: w.writesExperimental,
    approvalPolicy: w.approvalPolicy,
    locale: w.locale,
    quotas: w.quotas,
    createdAt: w.createdAt,
  });

  const deploymentWrites = {
    enabled: deps.config.writes?.enabled === true,
    experimental: deps.config.writes?.experimental === true,
  };

  /** Ticked box of a write switch (an unticked box is not sent). */
  const writeSwitch = (f: Form, name: string): boolean => flagged(f, name);

  const person = (u: UserRecord | undefined) =>
    u === undefined ? undefined : { name: u.name, email: u.email, disabled: u.disabledAt !== undefined };

  const grantRow = (gr: GrantRecord, u: UserRecord | undefined) => ({
    id: gr.id,
    userId: gr.userId,
    person: person(u),
    groups: gr.groups,
    customerData: gr.customerData,
    accounting: gr.accounting,
    writes: gr.writes,
    shopIds: gr.shopIds,
    quotas: gr.quotas,
    createdAt: gr.createdAt,
  });

  /** The shop picker of a grant page: only operator workspaces have one; the list comes from the stored key. */
  async function pickerFor(
    s: PanelSession,
    w: WorkspaceRecord,
    selected: readonly number[],
  ): Promise<Parameters<typeof view.resourcePages.grantNew>[0]['picker']> {
    if (w.role !== 'operator') return { kind: 'none' };
    const shops = await listWorkspaceShops(opFor(s, 'workspace.shops'), w);
    return shops.status === 'ok'
      ? { kind: 'list', shops: shops.shops, selected }
      : { kind: 'unavailable', selected };
  }

  // =============================================================================================================
  // Instances
  // =============================================================================================================

  get('/admin/instances', async (c, s) => {
    const r = await paged(c, '/admin/instances', (after) =>
      storage.instances.list({ limit: PAGE, ...(after === undefined ? {} : { after }) }),
    );
    if (r instanceof Response) return r;
    return page(
      view.resourcePages.instances({
        user: userOf(s),
        flash: flashOf(c),
        items: r.items.map(instanceRow),
        next: nextHref('/admin/instances', {}, r.next),
        isOwner: s.role === 'owner',
      }),
    );
  });

  get(
    '/admin/instances/new',
    async (c, s) => page(view.resourcePages.instanceNew({ user: userOf(s), flash: flashOf(c) })),
    true,
  );

  post('/admin/instances', true, async (c, s) => {
    const f = await form(c);
    const out = await run(s, 'instance.create', undefined, (q) =>
      createInstance(
        q,
        parse(
          InstanceCreate,
          pick({
            name: field(f, 'name'),
            apiBase: field(f, 'apiBase'),
            environment: field(f, 'environment'),
            tokenUrl: field(f, 'tokenUrl'),
          }),
        ),
      ),
    );
    return out.ok ? go(`/admin/instances/${out.value.id}`, 'created') : go('/admin/instances/new', out.code);
  });

  get('/admin/instances/:id', async (c, s) => {
    const id = idParam(c, 'id');
    const instance = id === undefined ? undefined : await storage.instances.get(id);
    if (instance === undefined) return notFoundPage();
    return page(
      view.resourcePages.instanceDetail({
        user: userOf(s),
        flash: flashOf(c),
        instance: instanceRow(instance),
        isOwner: s.role === 'owner',
      }),
    );
  });

  post('/admin/instances/:id/delete', true, async (c, s) => {
    const id = idParam(c, 'id');
    if (id === undefined) return notFoundPage();
    const here = `/admin/instances/${id}`;
    if (!confirmed(await form(c))) return go(here, 'confirm_needed');
    const out = await run(s, 'instance.delete', id, (q) => deleteInstance(q, id));
    return out.ok ? go('/admin/instances', 'deleted') : go(here, out.code);
  });

  // =============================================================================================================
  // Credentials (shared ones; a person's own keys are the account area's)
  // =============================================================================================================

  /** A shared credential by the id in the path, or undefined (personal keys are not shown or changed here). */
  async function sharedCredential(c: C): Promise<CredentialRecord | undefined> {
    const id = idParam(c, 'id');
    if (id === undefined) return undefined;
    const cred = await storage.credentials.get(id);
    return cred === undefined || cred.userId !== undefined ? undefined : cred;
  }

  get('/admin/credentials', async (c, s) => {
    const raw = new URL(c.req.url).searchParams.get('instance');
    const instanceId = raw !== null && IdParam.safeParse(raw).success ? raw : undefined;
    const r = await paged(c, '/admin/credentials', (after) =>
      storage.credentials.listShared({
        limit: PAGE,
        ...(after === undefined ? {} : { after }),
        ...(instanceId === undefined ? {} : { instanceId }),
      }),
    );
    if (r instanceof Response) return r;
    const { names } = await instanceChoices();
    return page(
      view.resourcePages.credentials({
        user: userOf(s),
        flash: flashOf(c),
        items: r.items.map((x) => credentialRow(x, names)),
        next: nextHref('/admin/credentials', { instance: instanceId }, r.next),
        isOwner: s.role === 'owner',
        instanceFilter: instanceId,
      }),
    );
  });

  get(
    '/admin/credentials/new',
    async (c, s) => {
      const { items } = await instanceChoices();
      const raw = new URL(c.req.url).searchParams.get('instance') ?? undefined;
      return page(
        view.resourcePages.credentialNew({
          user: userOf(s),
          flash: flashOf(c),
          instances: items.map((i) => ({ id: i.id, name: i.name })),
          selected: raw,
        }),
      );
    },
    true,
  );

  post('/admin/credentials', true, async (c, s) => {
    const f = await form(c);
    const out = await run(s, 'credential.create', undefined, (q) => {
      const shop = field(f, 'shopId');
      return createCredential(
        q,
        parse(
          CredentialCreate,
          pick({
            instanceId: field(f, 'instanceId'),
            name: field(f, 'name'),
            role: field(f, 'role'),
            authKind: field(f, 'authKind'),
            secret: asText(f['secret']),
            clientId: field(f, 'clientId'),
            shopId: shop === undefined ? undefined : Number(shop),
          }),
        ),
      );
    });
    return out.ok
      ? go(`/admin/credentials/${out.value.id}`, 'validated')
      : go('/admin/credentials/new', out.code);
  });

  get('/admin/credentials/:id', async (c, s) => {
    const cred = await sharedCredential(c);
    if (cred === undefined) return notFoundPage();
    const instance = await storage.instances.get(cred.instanceId);
    const names = new Map(instance === undefined ? [] : [[instance.id, instance.name]]);
    return page(
      view.resourcePages.credentialDetail({
        user: userOf(s),
        flash: flashOf(c),
        credential: credentialRow(cred, names),
        isOwner: s.role === 'owner',
      }),
    );
  });

  post('/admin/credentials/:id/secret', true, async (c, s) => {
    const cred = await sharedCredential(c);
    if (cred === undefined) return notFoundPage();
    const here = `/admin/credentials/${cred.id}`;
    const f = await form(c);
    const out = await run(s, 'credential.replace-secret', cred.id, (q) =>
      replaceSecret(q, cred.id, parse(SecretReplace, pick({ secret: asText(f['secret']) }))),
    );
    return go(here, out.ok ? 'validated' : out.code);
  });

  post('/admin/credentials/:id/validate', false, async (c, s) => {
    const cred = await sharedCredential(c);
    if (cred === undefined) return notFoundPage();
    const here = `/admin/credentials/${cred.id}`;
    const out = await run(s, 'credential.validate', cred.id, (q) => validateCredential(q, cred.id));
    return go(here, out.ok ? 'validated' : out.code);
  });

  post('/admin/credentials/:id/delete', true, async (c, s) => {
    const cred = await sharedCredential(c);
    if (cred === undefined) return notFoundPage();
    const here = `/admin/credentials/${cred.id}`;
    if (!confirmed(await form(c))) return go(here, 'confirm_needed');
    const out = await run(s, 'credential.delete', cred.id, (q) => deleteCredential(q, cred.id));
    return out.ok ? go('/admin/credentials', 'deleted') : go(here, out.code);
  });

  // =============================================================================================================
  // Workspaces
  // =============================================================================================================

  get('/admin/workspaces', async (c, s) => {
    const r = await paged(c, '/admin/workspaces', (after) =>
      storage.workspaces.list({ limit: PAGE, ...(after === undefined ? {} : { after }) }),
    );
    if (r instanceof Response) return r;
    const { names } = await instanceChoices();
    return page(
      view.resourcePages.workspaces({
        user: userOf(s),
        flash: flashOf(c),
        items: r.items.map((w) => workspaceRow(w, names)),
        next: nextHref('/admin/workspaces', {}, r.next),
      }),
    );
  });

  get('/admin/workspaces/new', async (c, s) => {
    const { items } = await instanceChoices();
    const raw = new URL(c.req.url).searchParams.get('instance');
    const chosen = raw === null ? undefined : items.find((i) => i.id === raw);
    const credentials =
      chosen === undefined
        ? []
        : (await storage.credentials.listShared({ limit: CHOICES, instanceId: chosen.id })).items;
    return page(
      view.resourcePages.workspaceNew({
        user: userOf(s),
        flash: flashOf(c),
        instances: items.map((i) => ({ id: i.id, name: i.name })),
        selected:
          chosen === undefined
            ? undefined
            : {
                instance: { id: chosen.id, name: chosen.name },
                credentials: credentials.map((x) => ({ id: x.id, name: x.name })),
              },
        groupChoices: GROUPS,
        isOwner: s.role === 'owner',
        passThroughOn: deps.config.passThrough,
      }),
    );
  });

  post('/admin/workspaces', false, async (c, s) => {
    const f = await form(c);
    const customerData = flagged(f, 'customerData');
    const accounting = flagged(f, 'accounting');
    const instanceId = field(f, 'instanceId');
    const back = `/admin/workspaces/new${instanceId === undefined ? '' : `?instance=${encodeURIComponent(instanceId)}`}`;
    if ((customerData || accounting) && s.role === 'owner') {
      const stale = staleLogin(s, back);
      if (stale !== undefined) return stale;
    }
    const out = await run(s, 'workspace.create', undefined, (q) =>
      createWorkspace(
        q,
        parse(
          PanelWorkspaceCreate,
          pick({
            slug: field(f, 'slug'),
            name: field(f, 'name'),
            mode: field(f, 'mode'),
            instanceId,
            credentialId: field(f, 'credentialId'),
            role: field(f, 'role'),
            groups: fields(f, 'groups'),
            customerData,
            accounting,
            locale: field(f, 'locale'),
          }),
        ),
      ),
    );
    return out.ok ? go(`/admin/workspaces/${out.value.id}`, 'created') : go(back, out.code);
  });

  /** A workspace by the id in the path with the names its pages show. */
  async function workspaceOf(c: C, name = 'id') {
    const id = idParam(c, name);
    const w = id === undefined ? undefined : await storage.workspaces.get(id);
    if (w === undefined) return undefined;
    const instance = await storage.instances.get(w.instanceId);
    const credential =
      w.credentialId === undefined ? undefined : await storage.credentials.get(w.credentialId);
    const names = new Map(instance === undefined ? [] : [[instance.id, instance.name]]);
    return { w, row: workspaceRow(w, names, credential?.name) };
  }

  get('/admin/workspaces/:id', async (c, s) => {
    const found = await workspaceOf(c);
    if (found === undefined) return notFoundPage();
    const { w, row } = found;
    const base = `/admin/workspaces/${w.id}`;
    const r = await paged(c, base, (after) =>
      storage.grants.list({ workspaceId: w.id, limit: PAGE, ...(after === undefined ? {} : { after }) }),
    );
    if (r instanceof Response) return r;
    // One query for the people on this page: the cost follows the page size, not the number of users.
    const people = new Map((await storage.users.getMany(r.items.map((x) => x.userId))).map((u) => [u.id, u]));
    return page(
      view.resourcePages.workspaceDetail({
        user: userOf(s),
        flash: flashOf(c),
        workspace: row,
        mcpUrl: `${pub.origin}/w/${w.slug}/mcp`,
        isOwner: s.role === 'owner',
        deploymentWrites,
        groupChoices: GROUPS,
        grants: r.items.map((x) => grantRow(x, people.get(x.userId))),
        nextGrants: nextHref(base, {}, r.next),
      }),
    );
  });

  post('/admin/workspaces/:id', false, async (c, s) => {
    const id = idParam(c, 'id');
    if (id === undefined) return notFoundPage();
    const here = `/admin/workspaces/${id}`;
    const f = await form(c);
    const customerData = flagged(f, 'customerData');
    const accounting = flagged(f, 'accounting');
    const current = await storage.workspaces.get(id);
    const writes = writeSwitch(f, 'writes');
    const writesExperimental = writeSwitch(f, 'writesExperimental');
    const policy = field(f, 'approvalPolicy');
    const turningOn =
      current !== undefined &&
      ((customerData && !current.customerData) ||
        (accounting && !current.accounting) ||
        (writes && !current.writes) ||
        (writesExperimental && !current.writesExperimental) ||
        (policy === 'client' && current.approvalPolicy !== 'client'));
    if (turningOn && s.role === 'owner') {
      const stale = staleLogin(s, here);
      if (stale !== undefined) return stale;
    }
    const out = await run(s, 'workspace.update', id, (q) =>
      updateWorkspace(
        q,
        id,
        parse(
          WorkspacePatch,
          pick({
            name: field(f, 'name'),
            groups: fields(f, 'groups'),
            customerData,
            accounting,
            writes,
            writesExperimental,
            approvalPolicy: policy,
            locale: field(f, 'locale'),
          }),
        ),
      ),
    );
    return go(here, out.ok ? 'saved' : out.code);
  });

  post('/admin/workspaces/:id/delete', true, async (c, s) => {
    const id = idParam(c, 'id');
    if (id === undefined) return notFoundPage();
    const here = `/admin/workspaces/${id}`;
    if (!confirmed(await form(c))) return go(here, 'confirm_needed');
    const out = await run(s, 'workspace.delete', id, (q) => deleteWorkspace(q, id));
    return out.ok ? go('/admin/workspaces', 'deleted') : go(here, out.code);
  });

  /** The quota fields of a form: an empty field removes the setting (no quota, or the workspace's for a grant). */
  const quotasOf = (f: Form): Record<string, unknown> =>
    Object.fromEntries(
      QUOTA_FIELDS.map((name) => {
        const text = field(f, name)?.trim();
        if (text === undefined) return [name, null];
        return [name, /^\d{1,10}$/.test(text) ? Number(text) : text];
      }),
    );

  post('/admin/workspaces/:id/quotas', false, async (c, s) => {
    const id = idParam(c, 'id');
    if (id === undefined) return notFoundPage();
    const f = await form(c);
    const out = await run(s, 'workspace.quotas', id, (q) =>
      updateWorkspace(q, id, parse(WorkspacePatch, { quotas: quotasOf(f) })),
    );
    return go(`/admin/workspaces/${id}`, out.ok ? 'saved' : out.code);
  });

  get('/admin/workspaces/:id/usage', async (c, s) => {
    const id = idParam(c, 'id');
    if (id === undefined || (await storage.workspaces.get(id)) === undefined) return notFoundPage();
    const base = `/admin/workspaces/${id}/usage`;
    const r = await paged(c, base, (after) =>
      workspaceUsage(opFor(s, 'workspace.usage'), id, {
        limit: PAGE,
        ...(after === undefined ? {} : { after }),
      }),
    );
    if (r instanceof Response) return r;
    return page(
      quotaPages.usage({
        user: userOf(s),
        flash: flashOf(c),
        workspace: { id, name: r.workspace.name },
        rows: r.items.map((i) => ({
          grantId: i.grant.id,
          person: i.user === undefined ? 'unknown user' : i.user.name,
          quotas: i.quotas,
          usage: i.usage,
        })),
        next: nextHref(base, {}, r.next),
        dayResetsAt: r.dayResetsAt,
        monthResetsAt: r.monthResetsAt,
      }),
    );
  });

  // =============================================================================================================
  // Grants
  // =============================================================================================================

  post('/admin/workspaces/:id/grants/:gid/quotas', false, async (c, s) => {
    const found = await grantOf(c);
    if (found === undefined) return notFoundPage();
    const { w, grant } = found;
    const f = await form(c);
    const out = await run(s, 'grant.quotas', grant.id, (q) =>
      updateGrant(q, grant.id, parse(GrantPatch, { quotas: quotasOf(f) })),
    );
    return go(`/admin/workspaces/${w.id}/grants/${grant.id}`, out.ok ? 'saved' : out.code);
  });

  get('/admin/workspaces/:id/grants/new', async (c, s) => {
    const found = await workspaceOf(c);
    if (found === undefined) return notFoundPage();
    const { w, row } = found;
    const raw = new URL(c.req.url).searchParams.get('email');
    const searched = raw === null || raw.trim() === '' ? undefined : raw.trim().toLowerCase().slice(0, 254);
    const who = searched === undefined ? undefined : await storage.users.byEmail(searched);
    const existing =
      who === undefined
        ? undefined
        : (await storage.grants.list({ workspaceId: w.id, userId: who.id, limit: 1 })).items[0];
    // The shop list is read from the instance only when the form that needs it is shown.
    const picker =
      who === undefined || existing !== undefined ? ({ kind: 'none' } as const) : await pickerFor(s, w, []);
    return page(
      view.resourcePages.grantNew({
        user: userOf(s),
        flash: flashOf(c),
        workspace: row,
        isOwner: s.role === 'owner',
        deploymentWrites,
        groupChoices: GROUPS,
        searched,
        found:
          who === undefined
            ? undefined
            : { id: who.id, name: who.name, email: who.email, disabled: who.disabledAt !== undefined },
        alreadyGranted: existing !== undefined,
        picker,
      }),
    );
  });

  post('/admin/workspaces/:id/grants', false, async (c, s) => {
    const id = idParam(c, 'id');
    if (id === undefined) return notFoundPage();
    const here = `/admin/workspaces/${id}`;
    const f = await form(c);
    const customerData = flagged(f, 'customerData');
    const accounting = flagged(f, 'accounting');
    const writes = writeSwitch(f, 'writes');
    if ((customerData || accounting || writes) && s.role === 'owner') {
      const stale = staleLogin(s, `${here}/grants/new`);
      if (stale !== undefined) return stale;
    }
    const out = await run(s, 'grant.create', undefined, async (q) => {
      const ws = await storage.workspaces.get(id);
      const shops = ws?.role === 'operator' ? shopIdsOf(f) : [];
      return createGrant(
        q,
        parse(
          GrantCreate,
          pick({
            workspaceId: id,
            userId: field(f, 'userId'),
            groups: fields(f, 'groups'),
            customerData,
            accounting,
            writes,
            shopIds: shops.length === 0 ? undefined : shops,
          }),
        ),
      );
    });
    return out.ok ? go(`${here}/grants/${out.value.id}`, 'created') : go(`${here}/grants/new`, out.code);
  });

  /** A grant of the workspace in the path (a grant of another workspace is not found here). */
  async function grantOf(c: C) {
    const found = await workspaceOf(c);
    const gid = idParam(c, 'gid');
    if (found === undefined || gid === undefined) return undefined;
    const grant = await storage.grants.get(gid);
    if (grant === undefined || grant.workspaceId !== found.w.id) return undefined;
    return { ...found, grant };
  }

  get('/admin/workspaces/:id/grants/:gid', async (c, s) => {
    const found = await grantOf(c);
    if (found === undefined) return notFoundPage();
    const { w, row, grant } = found;
    const who = await storage.users.get(grant.userId);
    return page(
      view.resourcePages.grantEdit({
        user: userOf(s),
        flash: flashOf(c),
        workspace: row,
        grant: grantRow(grant, who),
        isOwner: s.role === 'owner',
        deploymentWrites,
        groupChoices: GROUPS,
        picker: await pickerFor(s, w, grant.shopIds ?? []),
      }),
    );
  });

  post('/admin/workspaces/:id/grants/:gid', false, async (c, s) => {
    const found = await grantOf(c);
    if (found === undefined) return notFoundPage();
    const { w, grant } = found;
    const here = `/admin/workspaces/${w.id}/grants/${grant.id}`;
    const f = await form(c);
    const customerData = flagged(f, 'customerData');
    const accounting = flagged(f, 'accounting');
    const writes = writeSwitch(f, 'writes');
    const turningOn =
      (customerData && !grant.customerData) || (accounting && !grant.accounting) || (writes && !grant.writes);
    if (turningOn && s.role === 'owner') {
      const stale = staleLogin(s, here);
      if (stale !== undefined) return stale;
    }
    const out = await run(s, 'grant.update', grant.id, async (q) => {
      const shops = w.role === 'operator' ? shopIdsOf(f) : undefined;
      return updateGrant(
        q,
        grant.id,
        parse(GrantPatch, {
          groups: fields(f, 'groups'),
          customerData,
          accounting,
          writes,
          ...(shops === undefined ? {} : { shopIds: shops.length === 0 ? null : shops }),
        }),
      );
    });
    return go(here, out.ok ? 'saved' : out.code);
  });

  post('/admin/workspaces/:id/grants/:gid/delete', false, async (c, s) => {
    const found = await grantOf(c);
    if (found === undefined) return notFoundPage();
    const { w, grant } = found;
    const here = `/admin/workspaces/${w.id}/grants/${grant.id}`;
    if (!confirmed(await form(c))) return go(here, 'confirm_needed');
    const out = await run(s, 'grant.delete', grant.id, (q) => deleteGrant(q, grant.id));
    return out.ok ? go(`/admin/workspaces/${w.id}`, 'deleted') : go(here, out.code);
  });
}
