// SPDX-License-Identifier: Apache-2.0
/** @jsxImportSource hono/jsx */
// The resource pages (P4-04) with a hostile string in every data field: escaped, nothing inline, no secret field with a
// value, every form carries the CSRF token.
import { describe, expect, it } from 'vitest';
import { resources } from '../src/index.ts';
import { expectNoInline, HOSTILE } from './helpers.tsx';

const { resourcePages: pages } = resources;
const user = { name: HOSTILE, role: 'owner' as const, csrf: 'tok"en' };
const adminUser = { ...user, role: 'admin' as const };
const base = { user, flash: { kind: 'error' as const, text: HOSTILE } };

const instance = {
  id: 'ins_aaaaaaaaaaaaaaaaaaaaaaaaaa',
  name: HOSTILE,
  apiBase: HOSTILE,
  tokenUrl: HOSTILE,
  createdAt: 1_800_000_000_000,
};
const validation = { status: 'ok' as const, checkedAt: 1_800_000_000_000, shopId: 7, errorCode: HOSTILE };
const credential = {
  id: 'crd_aaaaaaaaaaaaaaaaaaaaaaaaaa',
  instanceId: instance.id,
  instanceName: HOSTILE,
  name: HOSTILE,
  role: 'operator' as const,
  authKind: 'oauth2' as const,
  hint: HOSTILE,
  clientId: HOSTILE,
  shopId: 3,
  validation,
  createdAt: 1_800_000_000_000,
};
const workspace = {
  id: 'wsp_aaaaaaaaaaaaaaaaaaaaaaaaaa',
  slug: HOSTILE,
  name: HOSTILE,
  mode: 'stored' as const,
  instanceId: instance.id,
  instanceName: HOSTILE,
  credentialId: credential.id,
  credentialName: HOSTILE,
  role: 'operator' as const,
  groups: [HOSTILE],
  customerData: true,
  accounting: false,
  writes: false,
  writesExperimental: false,
  approvalPolicy: 'panel' as const,
  locale: HOSTILE,
  createdAt: 1_800_000_000_000,
};
const grant = {
  id: 'grt_aaaaaaaaaaaaaaaaaaaaaaaaaa',
  userId: 'usr_aaaaaaaaaaaaaaaaaaaaaaaaaa',
  person: { name: HOSTILE, email: HOSTILE, disabled: true },
  groups: [HOSTILE],
  customerData: true,
  accounting: true,
  writes: false,
  shopIds: [1, 2],
  createdAt: 1_800_000_000_000,
};
const picker = { kind: 'list' as const, shops: [{ id: 9, name: HOSTILE }], selected: [9, 10] };

const all: Record<string, string> = {
  instances: pages.instances({
    ...base,
    items: [instance],
    next: '/admin/instances?after=a%22b',
    isOwner: true,
  }),
  instancesEmpty: pages.instances({ ...base, items: [], next: null, isOwner: false }),
  instanceNew: pages.instanceNew(base),
  instanceDetail: pages.instanceDetail({ ...base, instance, isOwner: true }),
  credentials: pages.credentials({
    ...base,
    items: [credential],
    next: null,
    isOwner: true,
    instanceFilter: HOSTILE,
  }),
  credentialNew: pages.credentialNew({
    ...base,
    instances: [{ id: instance.id, name: HOSTILE }],
    selected: HOSTILE,
  }),
  credentialNewNone: pages.credentialNew({ ...base, instances: [] }),
  credentialDetail: pages.credentialDetail({ ...base, credential, isOwner: true }),
  credentialDetailAdmin: pages.credentialDetail({ ...base, user: adminUser, credential, isOwner: false }),
  workspaces: pages.workspaces({ ...base, items: [workspace], next: null }),
  workspaceNewStep1: pages.workspaceNew({
    ...base,
    instances: [{ id: instance.id, name: HOSTILE }],
    groupChoices: ['core'],
    isOwner: true,
    passThroughOn: true,
  }),
  workspaceNewStep2: pages.workspaceNew({
    ...base,
    instances: [{ id: instance.id, name: HOSTILE }],
    selected: {
      instance: { id: instance.id, name: HOSTILE },
      credentials: [{ id: credential.id, name: HOSTILE }],
    },
    groupChoices: ['core', 'orders'],
    isOwner: false,
    passThroughOn: false,
  }),
  workspaceDetail: pages.workspaceDetail({
    ...base,
    deploymentWrites: { enabled: true, experimental: false },
    workspace,
    mcpUrl: HOSTILE,
    isOwner: true,
    groupChoices: [HOSTILE, 'core'],
    grants: [grant, { ...grant, person: undefined, shopIds: undefined }],
    nextGrants: '/admin/workspaces/x?after=c',
  }),
  workspaceDetailAdmin: pages.workspaceDetail({
    ...base,
    deploymentWrites: { enabled: true, experimental: false },
    user: adminUser,
    workspace,
    mcpUrl: 'u',
    isOwner: false,
    groupChoices: ['core'],
    grants: [],
    nextGrants: null,
  }),
  grantNewSearch: pages.grantNew({
    ...base,
    deploymentWrites: { enabled: true, experimental: true },
    workspace,
    isOwner: true,
    groupChoices: ['core'],
    alreadyGranted: false,
    picker: { kind: 'none' },
  }),
  grantNewFound: pages.grantNew({
    ...base,
    deploymentWrites: { enabled: true, experimental: true },
    workspace,
    isOwner: false,
    groupChoices: ['core'],
    searched: HOSTILE,
    found: { id: grant.userId, name: HOSTILE, email: HOSTILE, disabled: true },
    alreadyGranted: false,
    picker,
  }),
  grantNewMissing: pages.grantNew({
    ...base,
    deploymentWrites: { enabled: true, experimental: true },
    workspace,
    isOwner: true,
    groupChoices: [],
    searched: HOSTILE,
    alreadyGranted: false,
    picker: { kind: 'none' },
  }),
  grantNewTaken: pages.grantNew({
    ...base,
    deploymentWrites: { enabled: true, experimental: true },
    workspace,
    isOwner: true,
    groupChoices: [],
    searched: 'a',
    found: { id: grant.userId, name: 'a', email: 'a', disabled: false },
    alreadyGranted: true,
    picker: { kind: 'none' },
  }),
  grantEdit: pages.grantEdit({
    ...base,
    deploymentWrites: { enabled: false, experimental: false },
    workspace,
    grant,
    isOwner: true,
    groupChoices: [HOSTILE],
    picker,
  }),
  grantEditUnavailable: pages.grantEdit({
    ...base,
    deploymentWrites: { enabled: true, experimental: true },
    workspace,
    grant: { ...grant, person: undefined },
    isOwner: false,
    groupChoices: [],
    picker: { kind: 'unavailable', selected: [5] },
  }),
};

describe('resource pages', () => {
  it('are complete documents with nothing inline and every hostile string escaped', () => {
    for (const [name, markup] of Object.entries(all)) {
      expect(markup.startsWith('<!doctype html>'), name).toBe(true);
      expect(() => expectNoInline(markup), name).not.toThrow();
      expect(markup, name).not.toContain('<script>alert');
      expect(markup, name).not.toContain('<img src=x');
    }
  });

  it('carry the CSRF token in every POST form', () => {
    for (const [name, markup] of Object.entries(all)) {
      const forms = markup.match(/<form[^>]*method="post"[^>]*>/g) ?? [];
      const tokens = markup.match(/name="_csrf" value="tok&quot;en"/g) ?? [];
      // The footer's sign-out form is one of them.
      expect(tokens.length, name).toBe(forms.length);
    }
  });

  it('never give a secret field a value, and use a password input', () => {
    for (const name of ['credentialNew', 'credentialDetail']) {
      const input = /<input[^>]*name="secret"[^>]*>/.exec(all[name] as string)?.[0] ?? '';
      expect(input, name).toContain('type="password"');
      expect(input, name).not.toContain('value=');
      expect(input, name).toContain('autocomplete="off"');
    }
  });

  it('dangerous forms need the confirmation box', () => {
    for (const name of ['instanceDetail', 'credentialDetail', 'workspaceDetail', 'grantEdit'])
      expect(all[name], name).toContain('name="confirm" value="yes" required');
    expect(all['instanceDetail']).toContain(
      'action="/admin/instances/ins_aaaaaaaaaaaaaaaaaaaaaaaaaa/delete"',
    );
  });

  it('show admins an off data switch as text and an on switch as a box', () => {
    const admin = all['workspaceDetailAdmin'] as string;
    expect(admin).toContain('name="customerData"');
    expect(admin).toContain('Only an owner can turn this on.');
    expect(admin).not.toContain('name="accounting"');
    const owner = all['workspaceDetail'] as string;
    expect(owner).toContain('name="accounting"');
  });

  it('show the write switches, the experimental warning and the deployment state', () => {
    const owner = all['workspaceDetail'] as string;
    expect(owner).toContain('name="writes"');
    expect(owner).toContain('name="writesExperimental"');
    expect(owner).toContain('name="approvalPolicy"');
    expect(owner).toContain('unverified on a real Mirakl instance');
    expect(owner).toContain('MB_WRITES_EXPERIMENTAL=true');
    expect(owner).not.toContain('MB_WRITES=true and');
    const admin = all['workspaceDetailAdmin'] as string;
    expect(admin).not.toContain('name="writes"');
    expect(admin).not.toContain('name="approvalPolicy"');
    expect(all['grantNewSearch'] as string).not.toContain('MB_WRITES_EXPERIMENTAL=true');
    expect(all['grantEdit'] as string).toContain('MB_WRITES=true and');
  });

  it('show owner-only controls to owners only', () => {
    expect(all['credentialDetailAdmin']).not.toContain('Replace the secret');
    expect(all['credentialDetailAdmin']).toContain('Check now');
    expect(all['credentialDetail']).toContain('Replace the secret');
    expect(all['instancesEmpty']).not.toContain('Add an instance');
    expect(all['instances']).toContain('Add an instance');
  });

  it('render shop names only as escaped, capped option labels with the id as the value', () => {
    const markup = all['grantNewFound'] as string;
    expect(markup).toMatch(/<input[^>]*name="shops"[^>]*value="9"[^>]*checked/);
    expect(markup).toContain('9 - &lt;script&gt;');
    expect(markup).toMatch(/name="otherShops"[^>]*value="10"/);
    const fallback = all['grantEditUnavailable'] as string;
    expect(fallback).toContain('could not be loaded');
    expect(fallback).toMatch(/name="otherShops"[^>]*value="5"/);
  });

  it('lists carry only the next link, never offsets, pages or totals', () => {
    const markup = all['instances'] as string;
    expect(markup).toContain('rel="next"');
    expect(markup).not.toMatch(/offset|page=|previous|of \d+ results/i);
  });
});
