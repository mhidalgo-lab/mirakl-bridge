// SPDX-License-Identifier: Apache-2.0
/** @jsxImportSource hono/jsx */
import { describe, expect, it } from 'vitest';
import { accountPages, clientSnippets, TOKEN_PLACEHOLDER } from '../src/index.ts';
import { expectNoInline, HOSTILE } from './helpers.tsx';

const user = { name: HOSTILE, role: 'member' as const, csrf: 'tok"en' };
const view = {
  slug: 'harbor-lane',
  name: HOSTILE,
  mode: 'personal' as const,
  role: 'operator' as const,
  mcpUrl: 'https://team.example.test/w/harbor-lane/mcp',
  needsKey: false,
};
const snippets = clientSnippets({ name: 'mirakl-harbor-lane', url: view.mcpUrl, token: TOKEN_PLACEHOLDER });

function pages(): Record<string, string> {
  return {
    home: accountPages.home({
      user,
      items: [
        { slug: 'a-b', name: HOSTILE, mode: 'personal', role: 'seller', hasKey: false },
        { slug: 'c', name: HOSTILE, mode: 'stored', role: 'operator' },
        { slug: 'd', name: 'D', mode: 'personal', role: 'operator', hasKey: true },
      ],
      next: '/account?after=a%3Cb',
    }),
    homeEmpty: accountPages.home({ user, items: [] }),
    connect: accountPages.connect({ user, view, snippets }),
    connectNeedsKey: accountPages.connect({ user, view: { ...view, needsKey: true }, snippets }),
    connectCreated: accountPages.connect({
      user,
      view,
      snippets: clientSnippets({ name: 'n', url: view.mcpUrl, token: 'mbd_secretvalue' }),
      created: { token: 'mbd_secretvalue', name: HOSTILE, expiresAt: 1_800_000_000_000 },
    }),
    devices: accountPages.devices({
      user,
      items: [
        { id: 'tkn_a', name: HOSTILE, workspaceName: HOSTILE, createdAt: 1, revoked: false, expired: false },
        {
          id: 'tkn_b',
          name: 'b',
          workspaceName: 'w',
          createdAt: 1,
          lastUsedAt: 2,
          expiresAt: 3,
          revoked: true,
          expired: false,
        },
        {
          id: 'tkn_c',
          name: 'c',
          workspaceName: 'w',
          createdAt: 1,
          expiresAt: 3,
          revoked: false,
          expired: true,
        },
      ],
      next: '/account/devices?after=x',
    }),
    keys: accountPages.keys({
      user,
      items: [
        { workspaceId: 'wsp_a', workspaceName: HOSTILE, role: 'seller' },
        {
          workspaceId: 'wsp_b',
          workspaceName: 'B',
          role: 'operator',
          key: { hint: '…ab"<', status: 'ok', checkedAt: 5, createdAt: 4 },
        },
        {
          workspaceId: 'wsp_c',
          workspaceName: 'C',
          role: 'operator',
          key: { hint: 'zz', status: 'failed', createdAt: 4 },
        },
      ],
      next: '/account/keys?after=x',
    }),
    keysEmpty: accountPages.keys({ user, items: [] }),
    sessions: accountPages.sessions({
      user,
      items: [
        { id: 'ses_a', provider: 'google', createdAt: 1, lastSeenAt: 2, current: true },
        { id: 'ses_b', provider: 'github', createdAt: 1, lastSeenAt: 2, current: false },
      ],
    }),
    sessionsAlone: accountPages.sessions({
      user,
      items: [{ id: 'ses_a', provider: 'google', createdAt: 1, lastSeenAt: 2, current: true }],
    }),
  };
}

describe('account pages', () => {
  const all = pages();

  it('carry nothing inline and escape every hostile string', () => {
    for (const [name, markup] of Object.entries(all)) {
      expect(() => expectNoInline(markup), name).not.toThrow();
      expect(markup, name).not.toContain('<script>alert');
      expect(markup, name).not.toContain('<img src=x');
    }
  });

  it('every POST form carries the CSRF field and every danger form the confirm box', () => {
    for (const [name, markup] of Object.entries(all)) {
      const forms = markup.match(/<form[^>]*method="post"[\s\S]*?<\/form>/g) ?? [];
      for (const f of forms) expect(f, name).toContain('name="_csrf"');
    }
    expect(all['devices']).toContain('name="confirm" value="yes" required');
    expect(all['keys']).toContain('name="confirm" value="yes" required');
    expect(all['sessions']).toContain('name="confirm" value="yes" required');
  });

  it('shows the device token once, only in the response that made it', () => {
    expect(all['connectCreated']).toContain('mbd_secretvalue');
    expect(all['connectCreated']).toContain('Shown once');
    for (const name of ['connect', 'home', 'devices', 'keys', 'sessions'])
      expect(all[name]).not.toContain('mbd_');
    // The token form is only there before a token exists.
    expect(all['connect']).toContain('Create device token');
    expect(all['connectCreated']).not.toContain('Create device token');
  });

  it('says to store a key first on a personal workspace without one, and offers no token form', () => {
    const m = all['connectNeedsKey'] as string;
    expect(m).toContain('href="/account/keys"');
    expect(m).not.toContain('Create device token');
    expect(m).not.toContain('Claude Code');
  });

  it('lists every client on the connect page', () => {
    for (const label of [
      'Claude Code',
      'Claude Desktop',
      'VS Code',
      'Cursor',
      'Windsurf',
      'Any other client',
    ])
      expect(all['connect']).toContain(label);
  });

  it('never renders a stored key: only its last characters', () => {
    expect(all['keys']).toContain('…ab&quot;&lt;');
    expect(all['keys']).toContain('type="password"');
    expect(all['keys']).not.toMatch(/<input[^>]*type="password"[^>]*value=/);
  });

  it('offers "sign out everywhere else" only when there is another session', () => {
    expect(all['sessions']).toContain('/account/sessions/end-others');
    expect(all['sessionsAlone']).not.toContain('/account/sessions/end-others');
  });
});
