// SPDX-License-Identifier: Apache-2.0
// The write switches in the panel (ADR-0024): owner-only to turn on with a recent sign-in, CSRF, admins may turn off,
// the experimental warning and the deployment state on the page, "may write" on device tokens, the devices list and
// the audit rows.
import { describe, expect, it } from 'vitest';
import { WRITES_ON } from './helpers.ts';
import { ADA, BEN, type Panel, panel } from './panel-harness.ts';

const MIN = 60_000;
type Browser = ReturnType<Panel['browser']>;

async function signIn(p: Panel, role: 'owner' | 'admin' | 'member', person = role === 'owner' ? ADA : BEN) {
  if ((await p.storage.users.byEmail(person.email)) === undefined)
    await p.user(person.email, role, person.name);
  const b = p.browser();
  await b.signIn('oidc', person);
  const csrf = async (b2: Browser = b): Promise<string> =>
    /name="_csrf" value="([^"]+)"/.exec((await b2.fetch('/account')).text)?.[1] ?? '';
  return {
    b,
    csrf,
    post: async (path: string, form: Record<string, string> = {}) =>
      b.fetch(path, { method: 'POST', form: { _csrf: await csrf(), ...form } }),
  };
}

const flashOf = (location: string | null): string | null =>
  new URL(location ?? '/', 'https://x.test').searchParams.get('flash');
const pathOf = (location: string | null): string => new URL(location ?? '/', 'https://x.test').pathname;
const audits = async (p: Panel) => (await p.storage.audit.list({ limit: 100 })).items;

describe('workspace write switches in the panel', () => {
  it('shows the warning and what the deployment allows', async () => {
    const off = await panel();
    const w1 = await off.seed({ slug: 'one' });
    const owner1 = await signIn(off, 'owner');
    const page1 = await owner1.b.fetch(`/admin/workspaces/${w1.workspace.id}`);
    expect(page1.text).toContain('name="writes"');
    expect(page1.text).toContain('name="writesExperimental"');
    expect(page1.text).toContain('name="approvalPolicy"');
    expect(page1.text).toContain('unverified on a real Mirakl instance');
    expect(page1.text).toContain('MB_WRITES=true and');
    expect(page1.text).toContain('MB_WRITES_EXPERIMENTAL=true');

    const on = await panel({ config: { writes: WRITES_ON } });
    const w2 = await on.seed({ slug: 'two' });
    const owner2 = await signIn(on, 'owner');
    const page2 = await owner2.b.fetch(`/admin/workspaces/${w2.workspace.id}`);
    expect(page2.text).toContain('This deployment allows writes');
    expect(page2.text).not.toContain('Writes are off for this whole deployment');
  });

  it('keeps turning on to owners with a recent sign-in, and lets an admin turn off', async () => {
    const p = await panel({ config: { writes: WRITES_ON } });
    const seeded = await p.seed({ slug: 'seeded' });
    const id = seeded.workspace.id;
    const admin = await signIn(p, 'admin');
    const page = await admin.b.fetch(`/admin/workspaces/${id}`);
    expect(page.text).not.toContain('name="writes"');
    expect(page.text).not.toContain('name="approvalPolicy"');
    for (const form of [{ writes: '1' }, { writesExperimental: '1' }, { approvalPolicy: 'client' }]) {
      const r = await admin.post(`/admin/workspaces/${id}`, { name: 'seeded', ...form });
      expect(flashOf(r.location), JSON.stringify(form)).toBe('not_allowed');
    }
    expect(await p.storage.workspaces.get(id)).toMatchObject({ writes: false, writesExperimental: false });
    expect(
      (await audits(p)).filter((a) => a.action === 'workspace.update' && a.outcome === 'refused'),
    ).toHaveLength(3);

    // No CSRF token: refused before anything runs.
    const owner = await signIn(p, 'owner');
    const noCsrf = await owner.b.fetch(`/admin/workspaces/${id}`, {
      method: 'POST',
      form: { name: 'seeded', writes: '1' },
    });
    expect(noCsrf.status).toBe(403);

    // A stale sign-in is sent to sign in again.
    p.clock.advance(11 * MIN);
    const stale = await owner.post(`/admin/workspaces/${id}`, { name: 'seeded', writes: '1' });
    expect(pathOf(stale.location)).toBe('/auth/reauth');
    expect((await p.storage.workspaces.get(id))?.writes).toBe(false);

    const fresh = await signIn(p, 'owner');
    const ok = await fresh.post(`/admin/workspaces/${id}`, {
      name: 'seeded',
      writes: '1',
      writesExperimental: '1',
      approvalPolicy: 'client',
    });
    expect(flashOf(ok.location)).toBe('saved');
    expect(await p.storage.workspaces.get(id)).toMatchObject({
      writes: true,
      writesExperimental: true,
      approvalPolicy: 'client',
    });
    expect((await audits(p)).some((a) => a.action === 'workspace.writes' && a.outcome === 'ok')).toBe(true);

    // The admin sees the on switches as boxes to clear and turns them off (the policy goes back to the panel).
    const again = await admin.b.fetch(`/admin/workspaces/${id}`);
    expect(again.text).toContain('name="writes"');
    const off = await admin.post(`/admin/workspaces/${id}`, { name: 'seeded', approvalPolicy: 'panel' });
    expect(flashOf(off.location)).toBe('saved');
    expect(await p.storage.workspaces.get(id)).toMatchObject({
      writes: false,
      writesExperimental: false,
      approvalPolicy: 'panel',
    });
  });
});

describe('grant writes in the panel', () => {
  it('is owner-only to turn on, with a recent sign-in, and open to an admin to turn off', async () => {
    const p = await panel({ config: { writes: WRITES_ON } });
    const seeded = await p.seed({ slug: 'seeded' });
    const here = `/admin/workspaces/${seeded.workspace.id}/grants/${seeded.grantId}`;
    const admin = await signIn(p, 'admin');
    expect((await admin.b.fetch(here)).text).not.toContain('name="writes"');
    const refused = await admin.post(here, { groups: 'orders', writes: '1' });
    expect(flashOf(refused.location)).toBe('not_allowed');
    expect((await p.storage.grants.get(seeded.grantId))?.writes).toBe(false);

    const owner = await signIn(p, 'owner');
    p.clock.advance(11 * MIN);
    const stale = await owner.post(here, { groups: 'orders', writes: '1' });
    expect(pathOf(stale.location)).toBe('/auth/reauth');
    const fresh = await signIn(p, 'owner');
    const ok = await fresh.post(here, { groups: 'orders', writes: '1' });
    expect(flashOf(ok.location)).toBe('saved');
    expect((await p.storage.grants.get(seeded.grantId))?.writes).toBe(true);
    expect((await audits(p)).some((a) => a.action === 'grant.writes' && a.outcome === 'ok')).toBe(true);

    const off = await admin.post(here, { groups: 'orders' });
    expect(flashOf(off.location)).toBe('saved');
    expect((await p.storage.grants.get(seeded.grantId))?.writes).toBe(false);
  });
});

describe('device tokens that may write, from My devices', () => {
  const ENTRY = /mbd_[A-Za-z0-9_-]{43}/;

  it('offers the box only to a grant that allows writes, off by default, and lists the result', async () => {
    const p = await panel({ config: { writes: WRITES_ON } });
    const allowed = await p.seed({ slug: 'can-write', email: 'ada@example.com', writes: true });
    const ada = await signIn(p, 'member', ADA);
    const path = `/account/connect/${allowed.slug}`;
    const page = await ada.b.fetch(path);
    expect(page.text).toContain('name="writes"');
    expect(page.text).not.toMatch(/name="writes"[^>]*checked/);

    const plain = await ada.post(path, { name: 'plain' });
    expect(plain.status).toBe(200);
    const writing = await ada.post(path, { name: 'with writes', writes: '1' });
    expect(writing.status).toBe(200);
    expect(ENTRY.test(writing.text)).toBe(true);
    const tokens = (await p.storage.tokens.list({ userId: allowed.userId, kind: 'device', limit: 20 })).items;
    expect(tokens.find((t) => t.name === 'plain')?.writes).toBe(false);
    expect(tokens.find((t) => t.name === 'with writes')?.writes).toBe(true);
    expect((await audits(p)).some((a) => a.action === 'token.create_writes' && a.outcome === 'ok')).toBe(
      true,
    );
    const devices = await ada.b.fetch('/account/devices');
    expect(devices.text).toContain('May write');
    expect(devices.text).toContain('>writes<');
    expect(devices.text).toContain('read-only');
  });

  it('refuses a forged box when the grant does not allow writes', async () => {
    const p = await panel({ config: { writes: WRITES_ON } });
    const denied = await p.seed({ slug: 'no-write', email: 'ben@example.com', writes: { grant: false } });
    const ben = await signIn(p, 'member', BEN);
    const path = `/account/connect/${denied.slug}`;
    expect((await ben.b.fetch(path)).text).not.toContain('name="writes"');
    const r = await ben.post(path, { name: 'forged', writes: '1' });
    expect(flashOf(r.location)).toBe('invalid');
    expect(
      (await p.storage.tokens.list({ userId: denied.userId, kind: 'device', limit: 20 })).items.some(
        (t) => t.name === 'forged',
      ),
    ).toBe(false);
  });
});
