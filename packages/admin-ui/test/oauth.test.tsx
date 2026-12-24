// SPDX-License-Identifier: Apache-2.0
/** @jsxImportSource hono/jsx */
import { describe, expect, it } from 'vitest';
import {
  accountPages,
  type ConsentPageProps,
  consentPage,
  OAUTH_ERROR_CODES,
  type OAuthAdminProps,
  oauthAdminPage,
  oauthErrorPage,
  sanitizeClientName,
} from '../src/index.ts';
import { expectNoInline, HOSTILE } from './helpers.tsx';

const base: ConsentPageProps = {
  days: 90,
  client: { name: 'Example Assistant', verified: { kind: 'cimd', host: 'assistant.example.com' } },
  returnTo: { kind: 'web', label: 'assistant.example.com' },
  workspace: { name: 'Harbor Lane Market', slug: 'harbor-lane', role: 'operator' },
  groups: ['orders', 'catalog'],
  customerData: false,
  accounting: true,
  shopsNarrowed: true,
  role: 'member',
  person: { name: 'Ada', email: 'ada@example.com' },
  form: { action: '/oauth/authorize', csrf: 'csrf-1', request: 'sealed.value' },
};
const consent = (over: Partial<ConsentPageProps> = {}): string => consentPage({ ...base, ...over });

describe('consent page', () => {
  it('shows the name together with the verified host for a CIMD client, host first', () => {
    const m = consent();
    expect(m).toContain('Example Assistant');
    expect(m).toContain('from assistant.example.com');
    expect(m.indexOf('class="consent-host"')).toBeLessThan(m.indexOf('class="consent-name"'));
    expect(m).not.toContain('not verified');
  });

  it('warns that a DCR client is not verified, even when its name looks like a host', () => {
    for (const name of ['Example Assistant', 'claude.ai', 'https://claude.ai']) {
      const m = consent({ client: { name, verified: { kind: 'dcr' } } });
      expect(m).toContain('Registered on this server, not verified');
      expect(m).not.toContain('class="consent-host"');
    }
  });

  it('says Unnamed client without a name', () => {
    expect(consent({ client: { verified: { kind: 'dcr' } } })).toContain('Unnamed client');
    expect(
      consent({ client: { name: ' \u202e ', verified: { kind: 'cimd', host: 'a.example' } } }),
    ).toContain('Unnamed client');
  });

  it('shows return target, workspace, role, groups, switches, narrowing, person and the sentence', () => {
    const m = consent();
    expect(m).toContain('assistant.example.com');
    expect(m).toContain('Harbor Lane Market');
    expect(m).toContain('<code>harbor-lane</code>');
    expect(m).toContain('operator');
    expect(m).toContain('orders, catalog');
    expect(m).toContain('Customer data');
    expect(m).toContain('not included');
    expect(m).toContain('Only the shops your access is limited to');
    expect(m).toContain('Ada');
    expect(m).toContain('ada@example.com');
    expect(m).toContain(
      'It can do everything your access to this workspace allows, until you revoke it in your account.',
    );
    expect(m).toContain('The connection lasts at most 90 days. After that you approve it again.');
    expect(consent({ shopsNarrowed: false })).not.toContain('limited to');
  });

  it('describes loopback and native return targets', () => {
    expect(consent({ returnTo: { kind: 'loopback', label: '127.0.0.1' } })).toContain(
      'an app on this computer',
    );
    const native = consent({ returnTo: { kind: 'native', label: 'myapp' } });
    expect(native).toContain('myapp');
    expect(native).toContain('an app on this device');
  });

  it('has both buttons in one POST form with the CSRF and request fields, and no link for the name', () => {
    const m = consent();
    const forms = m.match(/<form[\s\S]*?<\/form>/g) ?? [];
    // the consent form, and the sign-out button of the page's footer (ADR-0039)
    expect(forms).toHaveLength(2);
    expect(forms.filter((x) => x.includes('action="/auth/sign-out"'))).toHaveLength(1);
    const f = forms.find((x) => x.includes('action="/oauth/authorize"')) as string;
    expect(f).toContain('method="post"');
    expect(f).toContain('action="/oauth/authorize"');
    expect(f).toContain('name="_csrf" value="csrf-1"');
    expect(f).toContain('name="request" value="sealed.value"');
    expect(f).toContain('name="decision" value="approve"');
    expect(f).toContain('name="decision" value="deny"');
    expect(f.indexOf('Approve')).toBeGreaterThan(-1);
    expect(f).toMatch(/value="deny" class="button button-secondary"/);
    const main = m.slice(m.indexOf('<main'), m.indexOf('</main>'));
    expect(main).not.toContain('<a ');
    expect(main).not.toContain('<img');
  });

  it('escapes hostile text everywhere and carries nothing inline', () => {
    const m = consent({
      client: { name: HOSTILE, verified: { kind: 'cimd', host: HOSTILE } },
      returnTo: { kind: 'web', label: HOSTILE },
      workspace: { name: HOSTILE, slug: HOSTILE, role: 'seller' },
      groups: [HOSTILE],
      person: { name: HOSTILE, email: HOSTILE },
      form: { action: '/oauth/authorize', csrf: HOSTILE, request: HOSTILE },
    });
    expect(() => expectNoInline(m)).not.toThrow();
    expect(m).not.toContain('<script>alert');
    expect(m).not.toContain('<img src=x');
    expect(m).toContain('&lt;script&gt;');
  });

  it('strips bidi and control characters and caps long names', () => {
    const m = consent({ client: { name: 'good\u202egnp.exe\u0007\n x', verified: { kind: 'dcr' } } });
    expect(m).not.toContain('\u202e');
    expect(m).not.toContain('\u0007');
    expect(m).toContain('good gnp.exe x');
    const long = sanitizeClientName('a'.repeat(5000));
    expect(Array.from(long).length).toBe(60);
    expect(long.endsWith('…')).toBe(true);
    expect(consent({ client: { name: 'b'.repeat(5000), verified: { kind: 'dcr' } } })).not.toContain(
      'b'.repeat(61),
    );
  });
});

describe('oauth error pages', () => {
  it('have fixed copy per code, no inline content, and never echo a request value', () => {
    const texts = new Set<string>();
    for (const code of OAUTH_ERROR_CODES) {
      const m = oauthErrorPage({ code });
      expect(() => expectNoInline(m), code).not.toThrow();
      expect(m, code).toContain('<h1>');
      texts.add(m);
    }
    expect(texts.size).toBe(OAUTH_ERROR_CODES.length);
  });

  it('device_cap links to the devices page and names the limit', () => {
    const m = oauthErrorPage({ code: 'device_cap' });
    expect(m).toContain('href="/account/devices"');
    expect(m).toContain('10 devices');
  });

  it('request_expired tells to start again from the app', () => {
    expect(oauthErrorPage({ code: 'request_expired' })).toContain('Start again from the app');
  });

  it('offers a "Return to" link only when given one, and escapes it', () => {
    expect(oauthErrorPage({ code: 'access_denied' })).not.toContain('Return to');
    const m = oauthErrorPage({
      code: 'access_denied',
      returnTo: {
        href: 'https://app.example/cb?error=access_denied&state=a%20b&x="><b>',
        label: 'app.example',
      },
    });
    expect(m).toContain('Return to app.example');
    expect(m).toContain('error=access_denied&amp;state=a%20b');
    expect(m).not.toContain('"><b>');
  });

  it('an unknown code falls back and echoes nothing', () => {
    const m = oauthErrorPage({ code: HOSTILE as never });
    expect(m).not.toContain('alert');
    expect(m).toContain('not valid');
  });
});

const user = { name: 'Root', role: 'owner' as const, csrf: 'tok' };
const admin: OAuthAdminProps = {
  user,
  clients: [
    {
      id: 'c1',
      kind: 'cimd',
      name: 'Example Assistant',
      verifiedHost: 'assistant.example.com',
      redirectHosts: ['assistant.example.com'],
      liveDevices: 3,
      lastUsedAt: 1_700_000_000_000,
      createdAt: 1_690_000_000_000,
    },
    {
      id: 'c2',
      kind: 'dcr',
      name: 'claude.ai',
      redirectHosts: ['127.0.0.1'],
      liveDevices: 0,
      createdAt: 1_690_000_000_000,
      disabledAt: 1_699_000_000_000,
    },
  ],
  next: 'cur sor',
  dcr: { on: false, canChange: true },
  refusals: [{ action: 'oauth.refused', count: 4 }],
  clientHostsAllowlist: ['*.example.com'],
};

describe('admin connected apps', () => {
  const m = oauthAdminPage(admin);

  it('lists clients with name and verification, a not-verified DCR client named like a host stays flagged', () => {
    expect(m).toContain('Example Assistant (from assistant.example.com)');
    expect(m).toContain('claude.ai (not verified)');
    expect(m).toContain('127.0.0.1');
  });

  it('has disable (danger form, with the consequence) and enable forms with CSRF', () => {
    expect(m).toContain('action="/admin/oauth/clients/c1/disable"');
    expect(m).toContain('action="/admin/oauth/clients/c2/enable"');
    expect(m).toContain('All its devices are revoked');
    expect(m).toContain('name="confirm" value="yes" required');
    for (const f of m.match(/<form[^>]*method="post"[\s\S]*?<\/form>/g) ?? [])
      expect(f).toContain('name="_csrf"');
  });

  it('has the DCR switch for owners with the warning, and read-only for admins', () => {
    expect(m).toContain('action="/admin/oauth/dcr"');
    expect(m).toContain('name="dcr" value="on"');
    expect(m).toContain('Anyone can register an app name');
    const on = oauthAdminPage({ ...admin, dcr: { on: true, canChange: true } });
    expect(on).toContain('name="dcr" value="off"');
    const ro = oauthAdminPage({ ...admin, dcr: { on: true, canChange: false } });
    expect(ro).not.toContain('action="/admin/oauth/dcr"');
    expect(ro).toContain('Only an owner can change this');
  });

  it('shows refusals, the allowlist, the pager and the nav entry', () => {
    expect(m).toContain('oauth.refused');
    expect(m).toContain('*.example.com');
    expect(m).toContain('/admin/oauth?after=cur+sor');
    expect(m).toContain('href="/admin/oauth" aria-current="page"');
  });

  it('has empty states', () => {
    const { next: _n, ...noNext } = admin;
    const e = oauthAdminPage({ ...noNext, clients: [], refusals: [], clientHostsAllowlist: [] });
    expect(e).toContain('No app has connected yet');
    expect(e).toContain('No refusals in the last 24 hours');
    expect(e).toContain('Any public host may describe an app');
  });

  it('escapes hostile data and carries nothing inline', () => {
    const h = oauthAdminPage({
      ...admin,
      clients: [
        {
          id: HOSTILE,
          kind: 'cimd',
          name: HOSTILE,
          verifiedHost: HOSTILE,
          redirectHosts: [HOSTILE],
          liveDevices: 1,
          createdAt: 1,
        },
      ],
      refusals: [{ action: HOSTILE, count: 1 }],
      clientHostsAllowlist: [HOSTILE],
    });
    expect(() => expectNoInline(h)).not.toThrow();
    expect(h).not.toContain('<script>alert');
    expect(h).not.toContain('<img src=x');
  });

  it('shows the nav entry to admins only', () => {
    const asMember = accountPages.devices({ user: { ...user, role: 'member' }, items: [] });
    expect(asMember).not.toContain('/admin/oauth');
  });
});

describe('account devices and connect page', () => {
  const item = {
    id: 'd1',
    name: 'Example Assistant',
    workspaceName: 'Harbor Lane Market',
    createdAt: 1,
    revoked: false,
    expired: false,
  };
  const m = accountPages.devices({
    user,
    items: [
      {
        ...item,
        id: 'd1',
        oauth: { clientName: 'Example Assistant', verifiedHost: 'a.example.com', kind: 'cimd' },
      },
      { ...item, id: 'd2', oauth: { clientName: 'claude.ai', kind: 'dcr' } },
      { ...item, id: 'd3', name: 'work laptop' },
    ],
  });

  it('labels OAuth devices and keeps the revoke button and plain tokens as before', () => {
    expect(m).toContain('Connected app: Example Assistant (from a.example.com)');
    expect(m).toContain('Connected app: claude.ai (not verified)');
    expect(m).toContain('work laptop');
    expect(m).not.toContain('Connected app: work laptop');
    for (const id of ['d1', 'd2', 'd3']) expect(m).toContain(`action="/account/devices/${id}/revoke"`);
  });

  it('connect page mentions OAuth only when enabled', () => {
    const view = {
      slug: 'harbor-lane',
      name: 'Harbor Lane Market',
      mode: 'stored' as const,
      role: 'operator' as const,
      mcpUrl: 'https://bridge.example.com/w/harbor-lane/mcp',
      needsKey: false,
    };
    const on = accountPages.connect({ user, view, snippets: [], oauthEnabled: true });
    expect(on).toContain('Clients that support OAuth can connect with just this address');
    expect(accountPages.connect({ user, view, snippets: [] })).not.toContain('support OAuth');
    expect(accountPages.connect({ user, view, snippets: [], oauthEnabled: false })).not.toContain(
      'support OAuth',
    );
  });
});
