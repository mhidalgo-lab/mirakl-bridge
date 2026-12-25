// SPDX-License-Identifier: Apache-2.0
/** @jsxImportSource hono/jsx */
import { describe, expect, it } from 'vitest';
import {
  type TokenRow,
  tokenCreatedPage,
  tokenCreatePage,
  tokenDetailPage,
  tokensListPage,
  type UserDetailProps,
  type UserRow,
  userCreatePage,
  userDetailPage,
  usersListPage,
} from '../src/index.ts';
import { expectNoInline, HOSTILE } from './helpers.tsx';

const user = { name: HOSTILE, role: 'owner' as const, csrf: 'tok"en' };
const person: UserRow = {
  id: 'usr_aaaaaaaaaaaaaaaaaaaaaaaaaa',
  name: HOSTILE,
  email: `${HOSTILE}@example.com`,
  role: 'admin',
  createdAt: 1_800_000_000_000,
  disabled: false,
};
const token: TokenRow = {
  id: 'tkn_aaaaaaaaaaaaaaaaaaaaaaaaaa',
  kind: 'device',
  name: HOSTILE,
  userId: person.id,
  userName: HOSTILE,
  workspaceId: 'wsp_aaaaaaaaaaaaaaaaaaaaaaaaaa',
  workspaceName: HOSTILE,
  createdAt: 1_800_000_000_000,
  status: 'live',
};
const detail = (over: Partial<UserDetailProps> = {}): UserDetailProps => ({
  user,
  person,
  identity: { provider: 'oidc', email: HOSTILE, createdAt: 1_800_000_000_000 },
  sessions: [{ createdAt: 1_800_000_000_000, lastSeenAt: 1_800_000_000_000, provider: 'oidc' }],
  grants: [{ workspaceId: 'wsp_aaaaaaaaaaaaaaaaaaaaaaaaaa', workspaceName: HOSTILE, groups: [HOSTILE] }],
  moreGrants: true,
  tokens: { device: 1, admin: 2 },
  can: { role: true, disable: true, erase: true, unbind: true, endSessions: true, addToken: true },
  roles: ['member', 'admin', 'owner'],
  self: false,
  ...over,
});

describe('people pages', () => {
  const pages: Record<string, string> = {
    users: usersListPage({ user, rows: [person], filters: { q: HOSTILE, role: 'admin' }, next: 'a b&c' }),
    usersEmpty: usersListPage({ user, rows: [], filters: {} }),
    userNew: userCreatePage({ user, roles: ['member'], values: { name: HOSTILE, email: HOSTILE } }),
    userDetail: userDetailPage(detail()),
    userDetailBare: userDetailPage(
      detail({
        identity: undefined,
        sessions: [],
        grants: [],
        moreGrants: false,
        can: {
          role: false,
          disable: false,
          erase: false,
          unbind: false,
          endSessions: false,
          addToken: false,
        },
        roles: [],
        self: true,
      }),
    ),
    userDetailDisabled: userDetailPage(detail({ person: { ...person, disabled: true } })),
    tokens: tokensListPage({ user, rows: [token], filters: { user: HOSTILE, kind: 'device' }, next: 'x/y' }),
    tokenDetail: tokenDetailPage({ user, token, canRevoke: true }),
    tokenDetailRevoked: tokenDetailPage({
      user,
      token: { ...token, status: 'revoked', revokedAt: 1 },
      canRevoke: true,
    }),
    tokenNew: tokenCreatePage({
      user,
      person: { id: person.id, name: HOSTILE, email: HOSTILE },
      values: { name: HOSTILE },
    }),
    tokenNewEmail: tokenCreatePage({
      user,
      values: { email: HOSTILE },
      errors: { email: HOSTILE, workspace: HOSTILE, name: HOSTILE, days: HOSTILE },
      workspaces: [{ slug: 'harbor-east', name: HOSTILE }],
    }),
    created: tokenCreatedPage({ user, token: 'mbd_secret-value', name: HOSTILE }),
  };

  it('are full documents with nothing inline and every hostile string escaped', () => {
    for (const [name, markup] of Object.entries(pages)) {
      expect(markup.startsWith('<!doctype html>'), name).toBe(true);
      expect(() => expectNoInline(markup), name).not.toThrow();
      expect(markup, name).not.toContain('<script>alert');
      expect(markup, name).not.toContain('<img src=x');
    }
  });

  it('put every action in a CSRF form and every danger action behind confirm', () => {
    const t = pages['userDetail'] ?? '';
    const forms = t.match(/<form method="post"/g) ?? [];
    expect(forms.length).toBeGreaterThan(4);
    expect((t.match(/name="_csrf"/g) ?? []).length).toBe(forms.length);
    for (const action of ['sessions', 'disable', 'unbind', 'erase'])
      expect(t).toMatch(
        new RegExp(
          `action="/admin/users/usr_[a-z]+/${action}"[^>]*>(?:(?!</form>).)*name="confirm" value="yes" required`,
        ),
      );
    expect(pages['tokenDetail']).toMatch(
      /\/revoke"[^>]*>(?:(?!<\/form>).)*name="confirm" value="yes" required/,
    );
  });

  it('hide what the person may not do, and never show the revoke form for a revoked token', () => {
    const t = pages['userDetailBare'] ?? '';
    // Forms of this user's page only (the nav also links /account/sessions).
    for (const word of [
      '/role"',
      '/disable"',
      '/unbind"',
      '/erase"',
      '/admin/users/usr_aaaaaaaaaaaaaaaaaaaaaaaaaa/sessions"',
    ])
      expect(t).not.toContain(word);
    expect(t).toContain('This is you.');
    expect(pages['tokenDetailRevoked']).not.toContain('/revoke"');
    expect(pages['userDetailDisabled']).toContain('/enable"');
  });

  it('show the new token once and never put it in a link', () => {
    const t = pages['created'] ?? '';
    expect(t).toContain('mbd_secret-value');
    expect(t).not.toMatch(/(?:href|action)="[^"]*mbd_secret/);
    for (const [name, markup] of Object.entries(pages))
      if (name !== 'created') expect(markup, name).not.toContain('mbd_secret');
  });

  it('page with encoded cursors and filters', () => {
    expect(pages['users']).toContain('href="/admin/users?q=');
    expect(pages['users']).toContain('after=a+b%26c');
    expect(pages['users']).not.toContain('Previous');
    expect(pages['usersEmpty']).toContain('There are no users yet.');
    expect(pages['users']).not.toContain('There are no users yet.');
  });
});
