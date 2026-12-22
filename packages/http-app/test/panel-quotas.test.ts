// SPDX-License-Identifier: Apache-2.0
// Quota forms and the usage page of the panel (ADR-0028).

import { describe, expect, it } from 'vitest';
import { ADA, BEN, panel } from './panel-harness.ts';

describe('quotas in the panel', () => {
  it('lets an admin set a workspace default and a person’s override, and see the usage', async () => {
    const p = await panel();
    const seeded = await p.seed();
    await p.user(BEN.email, 'admin', BEN.name);
    const b = p.browser();
    await b.signIn('oidc', BEN);
    const csrf = /name="_csrf" value="([^"]+)"/.exec((await b.fetch('/account')).text)?.[1] ?? '';
    const base = `/admin/workspaces/${seeded.workspace.id}`;
    const post = (path: string, form: Record<string, string>) =>
      b.fetch(path, { method: 'POST', form: { _csrf: csrf, ...form } });
    const flashOf = (l: string | null) => new URL(l ?? '/', 'https://x.test').searchParams.get('flash');

    const set = await post(`${base}/quotas`, { callsPerDay: '25', upstreamPerMonth: '' });
    expect(flashOf(set.location)).toBe('saved');
    expect((await p.storage.workspaces.get(seeded.workspace.id))?.quotas).toEqual({ callsPerDay: 25 });
    const grantPath = `${base}/grants/${seeded.grantId}`;
    expect(flashOf((await post(`${grantPath}/quotas`, { callsPerDay: 'unlimited' })).location)).toBe('saved');
    expect((await p.storage.grants.get(seeded.grantId))?.quotas).toEqual({ callsPerDay: 'unlimited' });
    expect(flashOf((await post(`${grantPath}/quotas`, { callsPerDay: 'lots' })).location)).toBe('invalid');
    await post(`${grantPath}/quotas`, {});
    expect((await p.storage.grants.get(seeded.grantId))?.quotas).toBeUndefined();

    const detail = await b.fetch(base);
    expect(detail.text).toContain('value="25"');
    expect(detail.text).toContain(`${base}/usage`);
    const usage = await b.fetch(`${base}/usage`);
    expect(usage.status).toBe(200);
    expect(usage.text).toContain('0 of 25');
    const audit = (await p.storage.audit.list({ limit: 100 })).items.map((r) => r.action);
    expect(audit).toContain('workspace.quotas');
    expect(audit).toContain('grant.quotas');
  });

  it('refuses members and posts without a CSRF token', async () => {
    const p = await panel();
    const seeded = await p.seed();
    await p.user(ADA.email, 'member', ADA.name);
    const b = p.browser();
    await b.signIn('oidc', ADA);
    const base = `/admin/workspaces/${seeded.workspace.id}`;
    expect((await b.fetch(`${base}/usage`)).status).toBe(403);
    expect((await b.fetch(`${base}/quotas`, { method: 'POST', form: { callsPerDay: '1' } })).status).toBe(
      403,
    );
    expect((await p.storage.workspaces.get(seeded.workspace.id))?.quotas).toBeUndefined();
  });
});
