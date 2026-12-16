// SPDX-License-Identifier: Apache-2.0
/** @jsxImportSource hono/jsx */
import { describe, expect, it } from 'vitest';
import {
  type AuthPages,
  authPages,
  Badge,
  Button,
  Checkbox,
  DangerForm,
  DataTable,
  EmptyState,
  Facts,
  Flash,
  Form,
  Layout,
  LinkButton,
  nextHref,
  PageHeader,
  Pager,
  QueryForm,
  SecretOnce,
  SelectField,
  type SignInNotice,
  TextField,
  Time,
} from '../src/index.ts';
import { expectNoInline, HOSTILE, html } from './helpers.tsx';

const user = { name: HOSTILE, role: 'owner' as const, csrf: 'tok"en' };
const notices: SignInNotice[] = ['refused', 'signed-out', 'expired', 'none-configured', 'reauth'];

function everyPage(): Record<string, string> {
  const pages: Record<string, string> = {};
  const providers = [
    { id: 'google', label: 'Google', href: '/auth/start/google' },
    { id: 'cf-access', label: HOSTILE, href: '/auth/start/cf-access' },
  ] as const;
  pages['signIn'] = authPages.signIn({ providers });
  for (const n of notices) pages[`signIn:${n}`] = authPages.signIn({ providers, notice: n });
  pages['signIn:none'] = authPages.signIn({ providers: [] });
  pages['signIn:returnTo'] = authPages.signIn({ providers, returnTo: '/admin/users?after=a%20b&x=%3C' });
  pages['setup'] = authPages.setup({ csrf: 'c', email: HOSTILE, name: HOSTILE });
  pages['setup:refused'] = authPages.setup({ csrf: 'c', email: 'a@b.c', name: 'A', refused: true });
  pages['error'] = authPages.error({ status: 404, title: HOSTILE, message: HOSTILE });
  for (const role of ['owner', 'admin', 'member'] as const)
    for (const area of ['account', 'admin'] as const)
      pages[`home:${role}:${area}`] = authPages.home({ user: { name: HOSTILE, role }, csrf: 'c', area });
  return pages;
}

describe('auth pages', () => {
  const pages = everyPage();

  it('are full documents with the doctype, language, viewport and hashed assets', () => {
    for (const [name, markup] of Object.entries(pages)) {
      expect(markup.startsWith('<!doctype html><html lang="en">'), name).toBe(true);
      expect(markup, name).toContain('name="viewport"');
      expect(markup, name).toMatch(/href="\/assets\/panel\.[0-9a-f]{16}\.css"/);
      expect(markup, name).toMatch(/src="\/assets\/panel\.[0-9a-f]{16}\.js"/);
      expect(markup, name).toContain('<main id="main"');
    }
  });

  it('carry nothing inline and escape hostile strings', () => {
    for (const [name, markup] of Object.entries(pages)) {
      expect(() => expectNoInline(markup), name).not.toThrow();
      expect(markup, name).not.toContain('<script>alert');
      expect(markup, name).not.toContain('<img src=x');
    }
    expect(pages['error']).toContain('&lt;script&gt;');
  });

  it('shows a fixed text per notice and never says why a sign-in was refused', () => {
    const texts = notices.map((n) => pages[`signIn:${n}`]);
    expect(new Set(texts).size).toBe(notices.length);
    expect(pages['signIn:refused']).toContain('Sign-in was not completed');
    expect(pages['signIn:refused']).not.toMatch(/disabled|domain|unverified|no such|not invited/i);
    expect(pages['signIn:none']).toContain('No sign-in method is configured');
    expect(pages['signIn:none']).not.toContain('class="providers"');
  });

  it('renders provider buttons as GET links, with an encoded safe return path', () => {
    const plain = pages['signIn'] as string;
    expect(plain).toContain('<a class="button" href="/auth/start/google">Continue with Google</a>');
    expect(plain).not.toContain('<form');
    // The server builds the href, return path included; the page renders it as given.
    const withReturn = authPages.signIn({
      providers: [{ id: 'google', label: 'G', href: '/auth/start/google?return=%2Fadmin%2Fusers' }],
      returnTo: '/admin/users',
    });
    expect(withReturn).toContain('href="/auth/start/google?return=%2Fadmin%2Fusers"');
    const evil = authPages.signIn({
      providers: [{ id: 'google', label: 'G', href: '/auth/start/google' }],
      returnTo: 'javascript:alert(1)',
    });
    expect(evil).not.toContain('next=');
    expect(evil).not.toContain('javascript:');
    const offsite = authPages.signIn({
      providers: [{ id: 'google', label: 'G', href: '/auth/start/google' }],
      returnTo: '//evil.example/x',
    });
    expect(offsite).not.toContain('evil.example');
  });

  it('refuses a provider href that is not a local path', () => {
    expect(() =>
      authPages.signIn({ providers: [{ id: 'oidc', label: 'x', href: 'javascript:alert(1)' }] }),
    ).toThrow();
    expect(() =>
      authPages.signIn({ providers: [{ id: 'oidc', label: 'x', href: 'https://evil.example/' }] }),
    ).toThrow();
  });

  it('setup posts _csrf and code, never echoes a code, and keeps the field out of autofill', () => {
    const markup = pages['setup'] as string;
    expect(markup).toContain('method="post"');
    expect(markup).toContain('action="/auth/setup"');
    expect(markup).toContain('name="_csrf" value="c"');
    const input = markup.match(/<input[^>]*name="code"[^>]*>/)?.[0] ?? '';
    expect(input).toContain('type="password"');
    expect(input).toContain('autocomplete="off"');
    expect(input).not.toContain('value=');
    expect(pages['setup:refused']).toContain('That code was not accepted');
    expect(markup).not.toContain('That code was not accepted');
  });

  it('home has a sign-out POST form with _csrf and a role-aware nav', () => {
    const owner = pages['home:owner:admin'] as string;
    expect(owner).toMatch(/<form[^>]*method="post"[^>]*action="\/auth\/sign-out"/);
    expect(owner).toContain('name="_csrf" value="c"');
    for (const label of ['Instances', 'Credentials', 'Workspaces', 'Users', 'Tokens', 'Audit', 'Usage'])
      expect(owner).toContain(`>${label}</a>`);
    for (const label of ['Connect', 'My devices', 'My keys']) expect(owner).toContain(`>${label}</a>`);
    const member = pages['home:member:account'] as string;
    expect(member).toContain('>Connect</a>');
    expect(member).not.toContain('>Instances</a>');
    expect(member).not.toContain('>Audit</a>');
    expect(member).toContain('aria-current="page"');
  });

  it('matches the AuthPages shape the HTTP app injects', () => {
    const shape: AuthPages = authPages;
    expect(Object.keys(shape).sort()).toEqual(['error', 'home', 'setup', 'signIn']);
  });
});

describe('components', () => {
  const render = (node: Parameters<typeof html>[0]): string => html(node);
  const cases: Record<string, Parameters<typeof html>[0]> = {
    layout: (
      <Layout title={HOSTILE} user={user} current="/admin/users" flash={{ kind: 'error', text: HOSTILE }}>
        <PageHeader
          title={HOSTILE}
          lead={HOSTILE}
          actions={<LinkButton href="/admin/users">New</LinkButton>}
        />
      </Layout>
    ),
    form: (
      <Layout title="t">
        <Form action="/admin/x" csrf="c">
          <TextField name="a" label={HOSTILE} hint={HOSTILE} error={HOSTILE} value={HOSTILE} required />
          <SelectField
            name="b"
            label="b"
            value={HOSTILE}
            options={[{ value: HOSTILE, label: HOSTILE }]}
            error={HOSTILE}
          />
          <Checkbox name="c" label={HOSTILE} hint={HOSTILE} checked />
          <Button variant="danger">{HOSTILE}</Button>
        </Form>
        <QueryForm action="/admin/audit" label={HOSTILE}>
          <TextField name="q" label="q" value={HOSTILE} />
        </QueryForm>
      </Layout>
    ),
    danger: (
      <Layout title="t">
        <DangerForm action="/admin/tokens/1/revoke" csrf="c" warning={HOSTILE} submit={HOSTILE} id="x">
          <input type="hidden" name="id" value={HOSTILE} />
        </DangerForm>
      </Layout>
    ),
    secret: (
      <Layout title="t">
        <SecretOnce id="token" label={HOSTILE} value={HOSTILE} />
      </Layout>
    ),
    table: (
      <Layout title="t">
        <DataTable
          caption={HOSTILE}
          rows={[{ n: HOSTILE }]}
          columns={[{ header: HOSTILE, cell: (r: { n: string }) => r.n }]}
          empty="none"
          next={nextHref('/admin/users', { q: HOSTILE }, HOSTILE)}
        />
        <DataTable caption="c" rows={[]} columns={[{ header: 'h', cell: () => null }]} empty={HOSTILE} />
      </Layout>
    ),
    misc: (
      <Layout title="t">
        <Facts items={[[HOSTILE, <Badge tone="ok">{HOSTILE}</Badge>]]} />
        <EmptyState>{HOSTILE}</EmptyState>
        <Flash message={{ kind: 'success', text: HOSTILE }} />
        <Time at={0} />
      </Layout>
    ),
  };

  for (const [name, node] of Object.entries(cases)) {
    it(`${name}: escapes hostile strings and has no inline script, style or handler`, () => {
      const markup = render(node);
      expect(() => expectNoInline(markup)).not.toThrow();
      expect(markup).not.toContain('<script>alert');
      expect(markup).not.toContain('<img src=x');
      expect(markup).toContain('&lt;script&gt;');
    });
  }

  it('every POST form carries _csrf, every GET form does not', () => {
    for (const node of Object.values(cases)) {
      const markup = render(node);
      for (const form of markup.match(/<form[\s\S]*?<\/form>/g) ?? []) {
        if (form.includes('method="post"')) expect(form).toContain('name="_csrf"');
        else expect(form).not.toContain('name="_csrf"');
      }
    }
    expect(render(cases['layout'] as never)).toContain('action="/auth/sign-out"');
  });

  it('refuses any href or action that is not a same-origin path', () => {
    for (const bad of [
      'javascript:alert(1)',
      'https://evil.example/',
      '//evil.example',
      '/\\evil',
      '',
      'x',
      '/a b',
      '/a\nb',
    ]) {
      expect(() => html(<LinkButton href={bad}>x</LinkButton>), bad).toThrow();
      expect(() => html(<Form action={bad} csrf="c" />), bad).toThrow();
      expect(() => html(<QueryForm action={bad} label="x" />), bad).toThrow();
      expect(() => html(<Pager label="x" next={bad} />), bad).toThrow();
      expect(() => nextHref(bad, {}, 'c'), bad).toThrow();
    }
  });

  it('keyset pager emits only a next link with an encoded cursor and no offsets', () => {
    const next = nextHref(
      '/admin/users',
      { q: 'a&b', empty: '', after: 'old', role: undefined },
      'c=u/r&s o',
    );
    expect(next).toBe('/admin/users?q=a%26b&after=c%3Du%2Fr%26s+o');
    expect(nextHref('/admin/users', {}, null)).toBeNull();
    expect(nextHref('/admin/users', {}, '')).toBeNull();
    const markup = html(<Pager label="Users pages" next={next} />);
    expect(markup.match(/<a /g)).toHaveLength(1);
    expect(markup).toContain('rel="next"');
    expect(markup).toContain('href="/admin/users?q=a%26b&amp;after=c%3Du%2Fr%26s+o"');
    expect(markup).not.toMatch(/offset|page=|previous|prev/i);
    expect(html(<Pager label="x" next={null} />)).toBe('<!doctype html>');
  });

  it('a danger form needs its box ticked and posts confirm=yes', () => {
    const markup = html(
      <DangerForm action="/admin/x" csrf="c" warning="Revoke it." submit="Revoke" id="r1" />,
    );
    expect(markup).toMatch(/<input type="checkbox" id="r1-confirm" name="confirm" value="yes" required/);
    expect(markup).toContain('data-confirm="Revoke it."');
    expect(markup).toContain('button-danger');
  });

  it('a password field never gets a value', () => {
    const markup = html(<TextField name="p" label="p" type="password" value="hunter2" />);
    expect(markup).not.toContain('hunter2');
    expect(markup).toContain('autocomplete="off"');
  });

  it('required fields say so in text, fields tie hint and error with aria', () => {
    const markup = html(<TextField name="a" label="Name" hint="h" error="e" required />);
    expect(markup).toContain('(required)');
    expect(markup).toContain('aria-describedby="a-hint a-error"');
    expect(markup).toContain('aria-invalid="true"');
  });

  it('the secret box has a copy button that stays hidden until the script reveals it', () => {
    const markup = html(<SecretOnce id="tok" label="Token" value="mb_abc" />);
    expect(markup).toContain('data-copy="tok"');
    expect(markup).toMatch(/<button[^>]*data-copy="tok"[^>]*hidden/);
    expect(markup).toContain('mb_abc');
  });
});

describe('the inline-content detector', () => {
  it('catches what the CSP forbids', () => {
    for (const bad of [
      '<p onclick="x()">a</p>',
      '<p style="color:red">a</p>',
      '<script>alert(1)</script>',
      '<style>p{}</style>',
      '<a href="javascript:alert(1)">a</a>',
      '<iframe src="/x"></iframe>',
    ]) {
      expect(() => expectNoInline(bad), bad).toThrow();
    }
    expect(() =>
      expectNoInline('<script src="/assets/panel.x.js" defer=""></script><p>onclick= style=</p>'),
    ).not.toThrow();
  });
});
