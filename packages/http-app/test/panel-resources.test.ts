// SPDX-License-Identifier: Apache-2.0
// The resource screens of the panel (P4-04): instances, credentials, workspaces and grants. Everything runs through the
// real app and the fake identity provider; every change goes through the shared operations of the admin API.
import { newId, type Storage } from '@mirakl-bridge/storage';
import { openSqliteStorage } from '@mirakl-bridge/storage-sqlite';
import { describe, expect, it } from 'vitest';
import { FAKE_OPERATOR_KEY, FAKE_SELLER_KEY } from '../../core/test/harness/index.ts';
import { ADA, BEN, type Panel, panel } from './panel-harness.ts';

const MIN = 60_000;
const HOSTILE = '<script>alert(1)</script>';

type Browser = ReturnType<Panel['browser']>;

interface Who {
  readonly p: Panel;
  readonly b: Browser;
  csrf(): Promise<string>;
  post(path: string, form?: Record<string, string>, withCsrf?: boolean): ReturnType<Browser['fetch']>;
}

async function signIn(
  p: Panel,
  role: 'owner' | 'admin' | 'member',
  person = role === 'owner' ? ADA : BEN,
): Promise<Who> {
  await p.user(person.email, role, person.name);
  const b = p.browser();
  await b.signIn('oidc', person);
  const csrf = async (): Promise<string> =>
    /name="_csrf" value="([^"]+)"/.exec((await b.fetch('/account')).text)?.[1] ?? '';
  return {
    p,
    b,
    csrf,
    async post(path, form = {}, withCsrf = true) {
      return b.fetch(path, { method: 'POST', form: withCsrf ? { _csrf: await csrf(), ...form } : form });
    },
  };
}

const flashOf = (location: string | null): string | null =>
  new URL(location ?? '/', 'https://x.test').searchParams.get('flash');
const pathOf = (location: string | null): string => new URL(location ?? '/', 'https://x.test').pathname;

const audits = async (p: Panel) => (await p.storage.audit.list({ limit: 100 })).items;

/** Counts every call made on the storage (repositories and their methods) while a request runs. */
function counted(inner: Storage): { storage: Storage; calls: () => number; reset: () => void } {
  let n = 0;
  const wrap = <T extends object>(o: T): T =>
    new Proxy(o, {
      get(target, key, receiver) {
        const v = Reflect.get(target, key, receiver);
        if (typeof v === 'function')
          return (...args: unknown[]) => {
            n++;
            return (v as (...a: unknown[]) => unknown).apply(target, args);
          };
        return v !== null && typeof v === 'object' ? wrap(v) : v;
      },
    });
  return {
    storage: wrap(inner),
    calls: () => n,
    reset: () => {
      n = 0;
    },
  };
}

const instanceForm = { name: 'quay', apiBase: 'https://quay-lane.mirakl.net/api' };

describe('access', () => {
  it('sends the signed-out to sign-in and refuses members on every resource page', async () => {
    const p = await panel();
    const seeded = await p.seed();
    const out = p.browser();
    for (const path of ['/admin/instances', '/admin/credentials', '/admin/workspaces'])
      expect((await out.fetch(path)).status, path).toBe(303);
    const member = await signIn(p, 'member', ADA);
    const paths = [
      '/admin/instances',
      '/admin/instances/new',
      `/admin/instances/${seeded.workspace.instanceId}`,
      '/admin/credentials',
      '/admin/credentials/new',
      '/admin/workspaces',
      '/admin/workspaces/new',
      `/admin/workspaces/${seeded.workspace.id}`,
      `/admin/workspaces/${seeded.workspace.id}/grants/new`,
      `/admin/workspaces/${seeded.workspace.id}/grants/${seeded.grantId}`,
    ];
    for (const path of paths) expect((await member.b.fetch(path)).status, path).toBe(403);
    for (const path of [
      '/admin/instances',
      '/admin/workspaces',
      `/admin/workspaces/${seeded.workspace.id}/delete`,
    ]) {
      const r = await member.post(path, { confirm: 'yes', name: 'x' });
      expect(r.status, path).toBe(403);
    }
    expect(await p.storage.workspaces.get(seeded.workspace.id)).toBeDefined();
  });

  it('shows admins the lists, and only the owner the owner-only forms and buttons', async () => {
    const p = await panel();
    const seeded = await p.seed();
    const admin = await signIn(p, 'admin');
    expect((await admin.b.fetch('/admin/instances')).text).not.toContain('Add an instance');
    expect((await admin.b.fetch('/admin/instances/new')).status).toBe(403);
    expect((await admin.b.fetch('/admin/credentials/new')).status).toBe(403);
    expect((await admin.b.fetch('/admin/credentials')).text).not.toContain('Add a credential');
    const ws = await admin.b.fetch(`/admin/workspaces/${seeded.workspace.id}`);
    expect(ws.status).toBe(200);
    expect(ws.text).toContain('Delete workspace');
    const owner = await signIn(p, 'owner');
    expect((await owner.b.fetch('/admin/instances')).text).toContain('Add an instance');
    expect((await owner.b.fetch('/admin/instances/new')).status).toBe(200);
  });

  it('refuses a post with no or a wrong CSRF token, and changes nothing', async () => {
    const p = await panel();
    const owner = await signIn(p, 'owner');
    expect((await owner.post('/admin/instances', instanceForm, false)).status).toBe(403);
    expect(
      (await owner.post('/admin/instances', { ...instanceForm, _csrf: 'x'.repeat(43) }, false)).status,
    ).toBe(403);
    expect((await p.storage.instances.list({})).items).toHaveLength(1);
  });
});

describe('instances', () => {
  it('lets an owner add one, under the server URL policy, and shows it', async () => {
    const p = await panel();
    const owner = await signIn(p, 'owner');
    const r = await owner.post('/admin/instances', instanceForm);
    expect(r.status).toBe(303);
    expect(flashOf(r.location)).toBe('created');
    const detail = await owner.b.fetch(r.location as string);
    expect(detail.text).toContain('https://quay-lane.mirakl.net/api');
    expect(detail.text).toContain('Created.');
    expect((await audits(p)).find((a) => a.action === 'instance.create')).toMatchObject({
      outcome: 'ok',
      kind: 'admin',
    });
    for (const apiBase of [
      'http://quay-lane.mirakl.net/api',
      'https://shop.example.com/api',
      'https://10.0.0.5/api',
      'https://user:pw@quay-lane.mirakl.net/api',
    ]) {
      const bad = await owner.post('/admin/instances', { name: 'other', apiBase });
      expect(flashOf(bad.location), apiBase).toBe('instance_url_refused');
      expect(pathOf(bad.location)).toBe('/admin/instances/new');
    }
    expect(await p.storage.instances.byName('other')).toBeUndefined();
    const dup = await owner.post('/admin/instances', instanceForm);
    expect(flashOf(dup.location)).toBe('conflict');
  });

  it('refuses an admin with a refused audit row and no change', async () => {
    const p = await panel();
    const admin = await signIn(p, 'admin');
    const r = await admin.post('/admin/instances', instanceForm);
    expect(flashOf(r.location)).toBe('not_allowed');
    expect(await p.storage.instances.byName('quay')).toBeUndefined();
    expect((await audits(p)).find((a) => a.action === 'instance.create')).toMatchObject({
      outcome: 'refused',
      errorCode: 'MB_FORBIDDEN',
      userId: expect.any(String),
    });
    const seeded = await p.seed();
    const del = await admin.post(`/admin/instances/${seeded.workspace.instanceId}/delete`, {
      confirm: 'yes',
    });
    expect(flashOf(del.location)).toBe('not_allowed');
    expect(await p.storage.instances.get(seeded.workspace.instanceId)).toBeDefined();
  });

  it('needs a recent sign-in to add or delete one', async () => {
    const p = await panel();
    const owner = await signIn(p, 'owner');
    p.clock.advance(11 * MIN);
    const form = await owner.b.fetch('/admin/instances/new');
    expect(pathOf(form.location)).toBe('/auth/reauth');
    const r = await owner.post('/admin/instances', instanceForm);
    expect(pathOf(r.location)).toBe('/auth/reauth');
    expect(await p.storage.instances.byName('quay')).toBeUndefined();
  });

  it('deletes only with the confirmation box, and not while in use', async () => {
    const p = await panel();
    const owner = await signIn(p, 'owner');
    const made = await p.storage.instances.create(
      { name: 'quay', apiBase: 'https://quay-lane.mirakl.net/api' },
      p.clock.now(),
    );
    const page = await owner.b.fetch(`/admin/instances/${made.id}`);
    expect(page.text).toContain('name="confirm" value="yes" required');
    const no = await owner.post(`/admin/instances/${made.id}/delete`);
    expect(flashOf(no.location)).toBe('confirm_needed');
    expect(await p.storage.instances.get(made.id)).toBeDefined();
    const yes = await owner.post(`/admin/instances/${made.id}/delete`, { confirm: 'yes' });
    expect(flashOf(yes.location)).toBe('deleted');
    expect(await p.storage.instances.get(made.id)).toBeUndefined();
    const seeded = await p.seed();
    const used = await owner.post(`/admin/instances/${seeded.workspace.instanceId}/delete`, {
      confirm: 'yes',
    });
    expect(flashOf(used.location)).toBe('conflict');
  });

  it('pages with a keyset cursor and escapes names', async () => {
    const p = await panel();
    const owner = await signIn(p, 'owner');
    for (let i = 0; i < 30; i++)
      await p.storage.instances.create(
        { name: `inst-${String(i).padStart(2, '0')}`, apiBase: 'https://harbor-lane.mirakl.net/api' },
        p.clock.now() + i,
      );
    const first = await owner.b.fetch('/admin/instances');
    expect(first.text.match(/href="\/admin\/instances\/ins_/g)).toHaveLength(25);
    const next = /href="(\/admin\/instances\?after=[^"]+)"/.exec(first.text)?.[1];
    expect(next).toBeDefined();
    const second = await owner.b.fetch((next as string).replace(/&amp;/g, '&'));
    expect(second.text.match(/href="\/admin\/instances\/ins_/g)).toHaveLength(6); // 31 in all with the seeded one
    expect(second.text).not.toContain('rel="next"');
    expect((await owner.b.fetch('/admin/instances?after=garbage')).location).toBe('/admin/instances');
  });
});

describe('credentials', () => {
  const create = (who: Who, instanceId: string, over: Record<string, string> = {}) =>
    who.post('/admin/credentials', {
      instanceId,
      name: 'main',
      role: 'operator',
      authKind: 'bearer',
      secret: FAKE_OPERATOR_KEY,
      ...over,
    });

  it('checks a key against the instance, stores only a working one and never shows the secret', async () => {
    const p = await panel();
    const owner = await signIn(p, 'owner');
    const { id: instanceId } = (await p.storage.instances.list({})).items[0] as { id: string };
    const form = await owner.b.fetch('/admin/credentials/new');
    const input = /<input[^>]*name="secret"[^>]*>/.exec(form.text)?.[0] ?? '';
    expect(input).toContain('type="password"');
    expect(input).not.toContain('value=');

    const ok = await create(owner, instanceId);
    expect(flashOf(ok.location)).toBe('validated');
    expect(ok.location).not.toContain(FAKE_OPERATOR_KEY);
    const detail = await owner.b.fetch(ok.location as string);
    expect(detail.text).toContain('ends in');
    expect(detail.text).toContain('The instance accepted it with the declared role.');
    const stored = (await p.storage.credentials.list({})).items;
    expect(stored).toHaveLength(1);
    expect(stored[0]?.validation?.status).toBe('ok');

    const wrong = await create(owner, instanceId, { name: 'bad', secret: 'not-a-real-key-123' });
    expect([flashOf(wrong.location), pathOf(wrong.location)]).toEqual([
      'credential_rejected',
      '/admin/credentials/new',
    ]);
    expect(wrong.location).not.toContain('not-a-real-key');
    const mismatch = await create(owner, instanceId, {
      name: 'shop',
      authKind: 'api-key',
      secret: FAKE_SELLER_KEY,
    });
    expect(flashOf(mismatch.location)).toBe('credential_mismatch');
    expect((await p.storage.credentials.list({})).items).toHaveLength(1);

    // The secret appears in no page, redirect, header, log or stored row (the sealed value is ciphertext).
    const everything = await p.everything();
    for (const key of [FAKE_OPERATOR_KEY, FAKE_SELLER_KEY, 'not-a-real-key-123'])
      expect(everything).not.toContain(key);
  });

  it('refuses an admin on create, replace and delete, but lets them check again', async () => {
    const p = await panel();
    const owner = await signIn(p, 'owner');
    const { id: instanceId } = (await p.storage.instances.list({})).items[0] as { id: string };
    const made = await create(owner, instanceId);
    const credId = pathOf(made.location).split('/').pop() as string;
    const before = await p.storage.credentials.get(credId);
    const admin = await signIn(p, 'admin');
    expect((await admin.b.fetch(`/admin/credentials/${credId}`)).text).not.toContain('Replace the secret');
    expect(flashOf((await create(admin, instanceId, { name: 'two' })).location)).toBe('not_allowed');
    expect(
      flashOf(
        (await admin.post(`/admin/credentials/${credId}/secret`, { secret: FAKE_OPERATOR_KEY })).location,
      ),
    ).toBe('not_allowed');
    expect(
      flashOf((await admin.post(`/admin/credentials/${credId}/delete`, { confirm: 'yes' })).location),
    ).toBe('not_allowed');
    const after = await p.storage.credentials.get(credId);
    expect(after?.sealed).toEqual(before?.sealed);
    expect(
      (await audits(p))
        .filter((a) => a.outcome === 'refused')
        .map((a) => a.action)
        .sort(),
    ).toEqual(['credential.create', 'credential.delete', 'credential.replace-secret']);
    p.fake.requests.length = 0;
    const again = await admin.post(`/admin/credentials/${credId}/validate`);
    expect(flashOf(again.location)).toBe('validated');
    expect(p.fake.apiRequests.length).toBeGreaterThan(0);
    expect((await audits(p)).find((a) => a.action === 'credential.validate')).toMatchObject({
      outcome: 'ok',
    });
  });

  it('replaces a secret only with one that works, then deletes with confirmation', async () => {
    const p = await panel();
    const owner = await signIn(p, 'owner');
    const { id: instanceId } = (await p.storage.instances.list({})).items[0] as { id: string };
    const made = await create(owner, instanceId);
    const credId = pathOf(made.location).split('/').pop() as string;
    const before = await p.storage.credentials.get(credId);
    const bad = await owner.post(`/admin/credentials/${credId}/secret`, { secret: 'wrong-wrong-wrong' });
    expect(flashOf(bad.location)).toBe('credential_rejected');
    expect((await p.storage.credentials.get(credId))?.sealed).toEqual(before?.sealed);
    const good = await owner.post(`/admin/credentials/${credId}/secret`, { secret: FAKE_OPERATOR_KEY });
    expect(flashOf(good.location)).toBe('validated');
    expect((await p.storage.credentials.get(credId))?.sealed).not.toEqual(before?.sealed);
    expect(flashOf((await owner.post(`/admin/credentials/${credId}/delete`)).location)).toBe(
      'confirm_needed',
    );
    expect(
      flashOf((await owner.post(`/admin/credentials/${credId}/delete`, { confirm: 'yes' })).location),
    ).toBe('deleted');
    expect(await p.storage.credentials.get(credId)).toBeUndefined();
    expect(await p.everything()).not.toContain(FAKE_OPERATOR_KEY);
  });

  it('needs a recent sign-in for create and replace', async () => {
    const p = await panel();
    const owner = await signIn(p, 'owner');
    const { id: instanceId } = (await p.storage.instances.list({})).items[0] as { id: string };
    p.clock.advance(11 * MIN);
    expect(pathOf((await create(owner, instanceId)).location)).toBe('/auth/reauth');
    expect(pathOf((await owner.b.fetch('/admin/credentials/new')).location)).toBe('/auth/reauth');
    expect((await p.storage.credentials.list({})).items).toHaveLength(0);
  });

  it('leaves personal keys out of the list and the detail page, and pages the shared ones', async () => {
    const p = await panel();
    const owner = await signIn(p, 'owner');
    const person = await p.user('cy@example.com');
    const { id: instanceId } = (await p.storage.instances.list({})).items[0] as { id: string };
    const sealed = { v: 1, kv: 1, dk: 'ZGF0YWtleQ', iv: 'aXZpdml2', ct: 'Y2lwaGVydGV4dA' } as const;
    const mk = (name: string, userId?: string, at = 0) =>
      p.storage.credentials.create(
        {
          id: newId('crd'),
          instanceId,
          name,
          role: 'seller',
          authKind: 'api-key',
          sealed,
          hint: 'abcd',
          ...(userId === undefined ? {} : { userId }),
        },
        p.clock.now() + at,
      );
    const mine = await mk('personal-key', person.id);
    for (let i = 0; i < 30; i++) {
      await mk(`shared-${String(i).padStart(2, '0')}`, undefined, i * 2);
      await mk(`personal-${String(i).padStart(2, '0')}`, person.id, i * 2 + 1);
    }
    const first = await owner.b.fetch('/admin/credentials');
    expect(first.text).not.toContain('personal-');
    expect(first.text.match(/href="\/admin\/credentials\/crd_/g)).toHaveLength(25);
    const next = /href="(\/admin\/credentials\?after=[^"]+)"/.exec(first.text)?.[1] as string;
    const second = await owner.b.fetch(next.replace(/&amp;/g, '&'));
    expect(second.text.match(/href="\/admin\/credentials\/crd_/g)).toHaveLength(5);
    expect(second.text).not.toContain('personal-');
    expect((await owner.b.fetch(`/admin/credentials/${mine.id}`)).status).toBe(404);
    expect((await owner.post(`/admin/credentials/${mine.id}/delete`, { confirm: 'yes' })).status).toBe(404);
    expect(await p.storage.credentials.get(mine.id)).toBeDefined();
  });

  it('escapes hostile credential names in every page', async () => {
    const p = await panel();
    const owner = await signIn(p, 'owner');
    const { id: instanceId } = (await p.storage.instances.list({})).items[0] as { id: string };
    const sealed = { v: 1, kv: 1, dk: 'ZGF0YWtleQ', iv: 'aXZpdml2', ct: 'Y2lwaGVydGV4dA' } as const;
    // Storage only accepts label names; hostile text can still reach a page through the hint field of old rows.
    const c = await p.storage.credentials.create(
      {
        id: newId('crd'),
        instanceId,
        name: 'plain',
        role: 'operator',
        authKind: 'api-key',
        sealed,
        hint: '<b>x',
      },
      p.clock.now(),
    );
    const list = await owner.b.fetch('/admin/credentials');
    const detail = await owner.b.fetch(`/admin/credentials/${c.id}`);
    for (const t of [list.text, detail.text]) {
      expect(t).not.toContain('<b>x');
      expect(t).toContain('&lt;b&gt;x');
    }
  });
});

describe('workspaces', () => {
  const instanceIdOf = async (p: Panel): Promise<string> =>
    ((await p.storage.instances.list({})).items[0] as { id: string }).id;

  async function storedCredential(p: Panel, role: 'operator' | 'seller' = 'operator'): Promise<string> {
    const seeded = await p.seed({ slug: `seed-${role}`, role });
    return seeded.workspace.credentialId as string;
  }

  it('creates a stored workspace and shows its address as text', async () => {
    const p = await panel();
    const owner = await signIn(p, 'owner');
    const instanceId = await instanceIdOf(p);
    const credentialId = await storedCredential(p);
    const step = await owner.b.fetch(`/admin/workspaces/new?instance=${instanceId}`);
    expect(step.text).toContain('name="credentialId"');
    expect(step.text).toContain(credentialId);
    const r = await owner.post('/admin/workspaces', {
      instanceId,
      slug: 'harbor',
      name: 'Harbor team',
      mode: 'stored',
      credentialId,
      groups: 'orders',
      locale: 'en_US',
    });
    expect(flashOf(r.location)).toBe('created');
    const w = await p.storage.workspaces.bySlug('harbor');
    expect(w).toMatchObject({
      mode: 'stored',
      role: 'operator',
      credentialId,
      customerData: false,
      accounting: false,
      groups: ['orders'],
      locale: 'en_US',
    });
    const page = await owner.b.fetch(`/admin/workspaces/${w?.id}`);
    expect(page.text).toContain('<code>https://mcp.example.test/w/harbor/mcp</code>');
    expect((await audits(p)).find((a) => a.action === 'workspace.create')).toMatchObject({
      outcome: 'ok',
      workspaceId: w?.id,
    });
    expect(
      flashOf(
        (await owner.post('/admin/workspaces', { instanceId, slug: 'harbor', name: 'x', credentialId }))
          .location,
      ),
    ).toBe('conflict');
    expect(
      flashOf(
        (await owner.post('/admin/workspaces', { instanceId, slug: 'Bad Slug', name: 'x', credentialId }))
          .location,
      ),
    ).toBe('invalid');
  });

  it('refuses a personal key as the stored credential of a workspace', async () => {
    const p = await panel();
    const owner = await signIn(p, 'owner');
    const instanceId = await instanceIdOf(p);
    const person = await p.user('cy@example.com');
    const sealed = { v: 1, kv: 1, dk: 'ZGF0YWtleQ', iv: 'aXZpdml2', ct: 'Y2lwaGVydGV4dA' } as const;
    const mine = await p.storage.credentials.create(
      {
        id: newId('crd'),
        instanceId,
        name: 'mine',
        role: 'operator',
        authKind: 'api-key',
        sealed,
        hint: 'abcd',
        userId: person.id,
      },
      p.clock.now(),
    );
    const r = await owner.post('/admin/workspaces', {
      instanceId,
      slug: 'sneaky',
      name: 'x',
      mode: 'stored',
      credentialId: mine.id,
    });
    expect(flashOf(r.location)).toBe('invalid');
    expect(await p.storage.workspaces.bySlug('sneaky')).toBeUndefined();
  });

  it('creates personal and pass-through workspaces under the server rules', async () => {
    const p = await panel();
    const owner = await signIn(p, 'owner');
    const instanceId = await instanceIdOf(p);
    const personal = await owner.post('/admin/workspaces', {
      instanceId,
      slug: 'mine',
      name: 'Own keys',
      mode: 'personal',
      role: 'seller',
      groups: 'orders',
    });
    expect(flashOf(personal.location)).toBe('created');
    expect(await p.storage.workspaces.bySlug('mine')).toMatchObject({ mode: 'personal', role: 'seller' });
    expect((await p.storage.workspaces.bySlug('mine'))?.credentialId).toBeUndefined();
    const noRole = await owner.post('/admin/workspaces', {
      instanceId,
      slug: 'norole',
      name: 'x',
      mode: 'personal',
    });
    expect(flashOf(noRole.location)).toBe('invalid');
    const off = await owner.post('/admin/workspaces', {
      instanceId,
      slug: 'pass',
      name: 'x',
      mode: 'pass-through',
      role: 'operator',
    });
    expect(flashOf(off.location)).toBe('pass_through_off');
    const p2 = await panel({ config: { passThrough: true } });
    const o2 = await signIn(p2, 'owner');
    const inst2 = await instanceIdOf(p2);
    const on = await o2.post('/admin/workspaces', {
      instanceId: inst2,
      slug: 'pass',
      name: 'x',
      mode: 'pass-through',
      role: 'operator',
    });
    expect(flashOf(on.location)).toBe('created');
    expect(await p2.storage.workspaces.bySlug('pass')).toMatchObject({
      mode: 'pass-through',
      role: 'operator',
    });
  });

  it('keeps the data switches to owners, with a recent sign-in, and lets admins turn them off', async () => {
    const p = await panel();
    const seeded = await p.seed({ slug: 'seeded', customerData: true, grantCustomerData: true });
    const instanceId = seeded.workspace.instanceId;
    const credentialId = seeded.workspace.credentialId as string;
    const admin = await signIn(p, 'admin');
    const refused = await admin.post('/admin/workspaces', {
      instanceId,
      slug: 'adm',
      name: 'x',
      credentialId,
      customerData: '1',
    });
    expect(flashOf(refused.location)).toBe('not_allowed');
    expect(await p.storage.workspaces.bySlug('adm')).toBeUndefined();
    const refusedRow = (await audits(p)).find((a) => a.action === 'workspace.create');
    expect(refusedRow).toMatchObject({ outcome: 'refused' });
    // An admin sees an off switch as text, and an on switch as a box they can clear.
    const page = await admin.b.fetch(`/admin/workspaces/${seeded.workspace.id}`);
    expect(page.text).toContain('name="customerData"');
    expect(page.text).toMatch(/Accounting documents: <span class="badge badge-muted">off<\/span>/);
    expect(page.text).not.toContain('name="accounting"');
    const forced = await admin.post(`/admin/workspaces/${seeded.workspace.id}`, {
      name: 'seeded',
      customerData: '1',
      accounting: '1',
    });
    expect(flashOf(forced.location)).toBe('not_allowed');
    expect((await p.storage.workspaces.get(seeded.workspace.id))?.accounting).toBe(false);
    const off = await admin.post(`/admin/workspaces/${seeded.workspace.id}`, { name: 'seeded' });
    expect(flashOf(off.location)).toBe('saved');
    expect((await p.storage.workspaces.get(seeded.workspace.id))?.customerData).toBe(false);

    const owner = await signIn(p, 'owner');
    p.clock.advance(11 * MIN);
    const stale = await owner.post(`/admin/workspaces/${seeded.workspace.id}`, {
      name: 'seeded',
      accounting: '1',
    });
    expect(pathOf(stale.location)).toBe('/auth/reauth');
    expect((await p.storage.workspaces.get(seeded.workspace.id))?.accounting).toBe(false);
    const fresh = p.browser();
    await fresh.signIn('oidc', ADA);
    const csrf = /name="_csrf" value="([^"]+)"/.exec((await fresh.fetch('/account')).text)?.[1] ?? '';
    const on = await fresh.fetch(`/admin/workspaces/${seeded.workspace.id}`, {
      method: 'POST',
      form: { _csrf: csrf, name: 'seeded', accounting: '1', groups: 'orders' },
    });
    expect(flashOf(on.location)).toBe('saved');
    expect(await p.storage.workspaces.get(seeded.workspace.id)).toMatchObject({
      accounting: true,
      groups: ['orders'],
    });
  });

  it('deletes with a recent sign-in and the confirmation box', async () => {
    const p = await panel();
    const seeded = await p.seed();
    const owner = await signIn(p, 'owner');
    const path = `/admin/workspaces/${seeded.workspace.id}/delete`;
    expect(flashOf((await owner.post(path)).location)).toBe('confirm_needed');
    p.clock.advance(11 * MIN);
    expect(pathOf((await owner.post(path, { confirm: 'yes' })).location)).toBe('/auth/reauth');
    expect(await p.storage.workspaces.get(seeded.workspace.id)).toBeDefined();
    const fresh = p.browser();
    await fresh.signIn('oidc', ADA);
    const csrf = /name="_csrf" value="([^"]+)"/.exec((await fresh.fetch('/account')).text)?.[1] ?? '';
    const r = await fresh.fetch(path, { method: 'POST', form: { _csrf: csrf, confirm: 'yes' } });
    expect(flashOf(r.location)).toBe('deleted');
    expect(await p.storage.workspaces.get(seeded.workspace.id)).toBeUndefined();
    expect((await audits(p)).find((a) => a.action === 'workspace.delete')).toMatchObject({ outcome: 'ok' });
  });

  it('pages the list by keyset and escapes names', async () => {
    const p = await panel();
    const owner = await signIn(p, 'owner');
    const instanceId = await instanceIdOf(p);
    for (let i = 0; i < 30; i++)
      await p.storage.workspaces.create(
        {
          slug: `ws-${String(i).padStart(2, '0')}`,
          name: i === 0 ? HOSTILE : `ws ${i}`,
          mode: 'personal',
          instanceId,
          role: 'seller',
          groups: [],
          customerData: false,
          accounting: false,
        },
        p.clock.now() + i,
      );
    const first = await owner.b.fetch('/admin/workspaces');
    expect(first.text.match(/href="\/admin\/workspaces\/wsp_/g)).toHaveLength(25);
    expect(first.text).not.toContain(HOSTILE);
    expect(first.text).toContain('&lt;script&gt;');
    const next = /href="(\/admin\/workspaces\?after=[^"]+)"/.exec(first.text)?.[1] as string;
    const second = await owner.b.fetch(next.replace(/&amp;/g, '&'));
    expect(second.text.match(/href="\/admin\/workspaces\/wsp_/g)).toHaveLength(5);
  });
});

describe('grants', () => {
  it('finds a person by email, adds them, edits and removes them', async () => {
    const p = await panel();
    const seeded = await p.seed({ slug: 'harbor', email: 'seed@example.com' });
    const owner = await signIn(p, 'owner');
    const cy = await p.user('cy@example.com', 'member', 'Cy Quay');
    const base = `/admin/workspaces/${seeded.workspace.id}`;
    expect((await owner.b.fetch(`${base}/grants/new`)).text).not.toContain('name="userId"');
    expect((await owner.b.fetch(`${base}/grants/new?email=nobody@example.com`)).text).toContain(
      'No person with that email.',
    );
    const found = await owner.b.fetch(`${base}/grants/new?email=CY@example.com`);
    expect(found.text).toContain('Cy Quay');
    expect(found.text).toContain(`name="userId" value="${cy.id}"`);
    const add = await owner.post(`${base}/grants`, {
      userId: cy.id,
      groups: 'orders',
      shops: '2001',
      otherShops: '2003, 2003 9000',
      customerData: '1',
    });
    expect(flashOf(add.location)).toBe('created');
    const grant = (await p.storage.grants.list({ workspaceId: seeded.workspace.id, userId: cy.id })).items[0];
    expect(grant).toMatchObject({
      groups: ['orders'],
      customerData: true,
      accounting: false,
      shopIds: [2001, 2003, 9000],
    });
    expect((await owner.b.fetch(`${base}/grants/new?email=cy@example.com`)).text).toContain(
      'already has access',
    );
    expect(flashOf((await owner.post(`${base}/grants`, { userId: cy.id, groups: 'orders' })).location)).toBe(
      'conflict',
    );

    const edit = await owner.b.fetch(`${base}/grants/${grant?.id}`);
    expect(edit.text).toContain('Cy Quay');
    expect(edit.text).toMatch(/name="shops"[^>]*value="2001"[^>]*checked/);
    const saved = await owner.post(`${base}/grants/${grant?.id}`, {
      groups: 'orders',
      groups2: '',
      customerData: '1',
    });
    expect(flashOf(saved.location)).toBe('saved');
    expect((await p.storage.grants.get(grant?.id as string))?.shopIds).toBeUndefined(); // empty: every shop
    const bad = await owner.post(`${base}/grants/${grant?.id}`, { otherShops: 'abc' });
    expect(flashOf(bad.location)).toBe('invalid');

    expect(flashOf((await owner.post(`${base}/grants/${grant?.id}/delete`)).location)).toBe('confirm_needed');
    const gone = await owner.post(`${base}/grants/${grant?.id}/delete`, { confirm: 'yes' });
    expect(flashOf(gone.location)).toBe('deleted');
    expect(await p.storage.grants.get(grant?.id as string)).toBeUndefined();
    expect(
      (await audits(p)).filter((a) => a.action.startsWith('grant.')).map((a) => `${a.action}:${a.outcome}`),
    ).toEqual(
      expect.arrayContaining([
        'grant.create:ok',
        'grant.update:ok',
        'grant.delete:ok',
        'grant.create:refused',
        'grant.update:refused',
      ]),
    );
  });

  it('keeps the data switches of a grant to owners', async () => {
    const p = await panel();
    const seeded = await p.seed({ slug: 'harbor', customerData: true });
    const admin = await signIn(p, 'admin');
    const cy = await p.user('cy@example.com');
    const base = `/admin/workspaces/${seeded.workspace.id}`;
    const refused = await admin.post(`${base}/grants`, {
      userId: cy.id,
      groups: 'orders',
      customerData: '1',
    });
    expect(flashOf(refused.location)).toBe('not_allowed');
    expect((await p.storage.grants.list({ userId: cy.id })).items).toHaveLength(0);
    const ok = await admin.post(`${base}/grants`, { userId: cy.id, groups: 'orders' });
    expect(flashOf(ok.location)).toBe('created');
    const grant = (await p.storage.grants.list({ userId: cy.id })).items[0];
    const up = await admin.post(`${base}/grants/${grant?.id}`, { groups: 'orders', accounting: '1' });
    expect(flashOf(up.location)).toBe('not_allowed');
    expect((await p.storage.grants.get(grant?.id as string))?.accounting).toBe(false);
  });

  it('shows the shop picker for operator workspaces, from the stored key, as escaped capped labels', async () => {
    const p = await panel({ fake: { poison: `${HOSTILE}${'x'.repeat(300)}` } });
    const seeded = await p.seed({ slug: 'harbor' });
    const owner = await signIn(p, 'owner');
    const cy = await p.user('cy@example.com');
    const base = `/admin/workspaces/${seeded.workspace.id}`;
    p.fake.requests.length = 0;
    const r = await owner.b.fetch(`${base}/grants/new?email=cy@example.com`);
    expect(p.fake.apiRequests).toHaveLength(1);
    expect(p.fake.apiRequests[0]?.url).toContain('/shops');
    expect(r.text).toMatch(/name="shops"[^>]*value="2001"/);
    expect(r.text).toContain('2001 - Pine &amp; Pebble Outfitters');
    expect(r.text).not.toContain(HOSTILE);
    expect(r.text).toContain('&lt;script&gt;');
    expect(r.text).not.toContain('x'.repeat(100)); // capped
    // No upstream call until the form that needs the list is shown.
    p.fake.requests.length = 0;
    await owner.b.fetch(`${base}/grants/new`);
    await owner.b.fetch(`${base}/grants/new?email=nobody@example.com`);
    expect(p.fake.apiRequests).toHaveLength(0);
    // The stored value is the id list.
    await owner.post(`${base}/grants`, { userId: cy.id, groups: 'orders', shops: '2002' });
    expect((await p.storage.grants.list({ userId: cy.id })).items[0]?.shopIds).toEqual([2002]);
  });

  it('has no shop picker for a seller workspace, and falls back to typed ids when the list cannot load', async () => {
    const p = await panel();
    const seller = await p.seed({ slug: 'shop', role: 'seller' });
    const owner = await signIn(p, 'owner');
    await p.user('cy@example.com');
    const page = await owner.b.fetch(
      `/admin/workspaces/${seller.workspace.id}/grants/new?email=cy@example.com`,
    );
    expect(page.text).toContain('name="userId"');
    expect(page.text).not.toContain('name="otherShops"');
    const sellerShop = await owner.post(`/admin/workspaces/${seller.workspace.id}/grants`, {
      userId: (await p.storage.users.byEmail('cy@example.com'))?.id as string,
      groups: 'orders',
      otherShops: '2001',
    });
    expect(flashOf(sellerShop.location)).toBe('created');
    expect(
      (await p.storage.grants.list({ workspaceId: seller.workspace.id })).items.at(-1)?.shopIds,
    ).toBeUndefined();

    const down = await panel({ fake: { status: 503 } });
    const op = await down.seed({ slug: 'harbor' });
    const o2 = await signIn(down, 'owner');
    await down.user('cy@example.com');
    const fallback = await o2.b.fetch(`/admin/workspaces/${op.workspace.id}/grants/new?email=cy@example.com`);
    expect(fallback.status).toBe(200);
    expect(fallback.text).toContain('could not be loaded');
    expect(fallback.text).toContain('name="otherShops"');
  });

  it('refuses a grant of another workspace in the path', async () => {
    const p = await panel();
    const a = await p.seed({ slug: 'one', email: 'a@example.com' });
    const b = await p.seed({ slug: 'two', email: 'b@example.com' });
    const owner = await signIn(p, 'owner');
    expect((await owner.b.fetch(`/admin/workspaces/${b.workspace.id}/grants/${a.grantId}`)).status).toBe(404);
    const r = await owner.post(`/admin/workspaces/${b.workspace.id}/grants/${a.grantId}/delete`, {
      confirm: 'yes',
    });
    expect(r.status).toBe(404);
    expect(await p.storage.grants.get(a.grantId)).toBeDefined();
  });

  it('pages the grants of a workspace by keyset, and the cost does not grow with the users', async () => {
    const counter = counted(openSqliteStorage(':memory:'));
    const p = await panel({ storage: counter.storage });
    const seeded = await p.seed({ slug: 'harbor' });
    const owner = await signIn(p, 'owner');
    const base = `/admin/workspaces/${seeded.workspace.id}`;
    const measure = async (path: string): Promise<number> => {
      counter.reset();
      const r = await owner.b.fetch(path);
      expect(r.status).toBe(200);
      return counter.calls();
    };
    // Fill the page (25 grants) so the page size is the same for both measurements.
    const ids: string[] = [];
    for (let i = 0; i < 29; i++) {
      const u = await p.storage.users.create(
        { name: i === 0 ? HOSTILE : `Person ${i}`, email: `p${i}@example.com`, role: 'member' },
        p.clock.now(),
      );
      ids.push(u.id);
      await p.storage.grants.create(
        {
          workspaceId: seeded.workspace.id,
          userId: u.id,
          groups: ['orders'],
          customerData: false,
          accounting: false,
        },
        p.clock.now() + i,
      );
    }
    const small = await measure(base);
    const smallSearch = await measure(`${base}/grants/new?email=p3@example.com`);
    for (let i = 0; i < 150; i++)
      await p.storage.users.create(
        { name: `Extra ${i}`, email: `extra${i}@example.com`, role: 'member' },
        p.clock.now(),
      );
    expect(await measure(base)).toBe(small);
    expect(await measure(`${base}/grants/new?email=p3@example.com`)).toBe(smallSearch);
    expect(small).toBeLessThan(20);

    const first = await owner.b.fetch(base);
    expect(first.text.match(new RegExp(`href="${base}/grants/grt_`, 'g'))).toHaveLength(25);
    expect(first.text).not.toContain(HOSTILE);
    expect(first.text).toContain('&lt;script&gt;');
    const next = /href="([^"]+\?after=[^"]+)"/.exec(first.text)?.[1] as string;
    const second = await owner.b.fetch(next.replace(/&amp;/g, '&'));
    expect(second.text.match(new RegExp(`href="${base}/grants/grt_`, 'g'))).toHaveLength(5);
    expect(second.text).not.toContain('rel="next"');
  });
});
