// SPDX-License-Identifier: Apache-2.0
// The panel's core flows in a real browser, one story from an empty server to a member calling a tool. The same file
// runs in two projects: with JavaScript and without it (the panel must work without it for every core flow). Invented
// people and the "Harbor Lane Market" world only.
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { type BrowserContext, expect, type Page, test } from '@playwright/test';
import { ADA, choose, env, GRACE, MALLORY, newContext, shoot, signIn, type Watch, watch } from './support.ts';

test.describe.configure({ mode: 'serial' });

let adminCtx: BrowserContext;
let memberCtx: BrowserContext;
let admin: Page;
let member: Page;
let adminWatch: Watch;
let memberWatch: Watch;
let deviceToken = '';
let personalWorkspaceId = '';

test.beforeAll(async ({ browser }, testInfo) => {
  adminCtx = await newContext(browser, testInfo);
  memberCtx = await newContext(browser, testInfo);
  admin = await adminCtx.newPage();
  member = await memberCtx.newPage();
  adminWatch = watch(admin);
  memberWatch = watch(member);
});

test.afterAll(async () => {
  await adminCtx.close();
  await memberCtx.close();
});

test('the sign-in page offers the configured provider and no inline script or style', async ({ page }) => {
  const w = watch(page);
  await page.goto('/auth/sign-in');
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Continue with Harbor Lane sign-in' })).toBeVisible();
  // The project really runs with or without JavaScript: the script marks the page when it runs.
  if (test.info().project.name === 'nojs') await expect(page.locator('html')).not.toHaveClass(/\bjs\b/);
  else await expect(page.locator('html')).toHaveClass(/\bjs\b/);
  await shoot(page, 'sign-in');
  w.expectClean();
  // Signed out, every panel page sends the browser to sign in.
  await page.goto('/admin/audit');
  await expect(page).toHaveURL(/\/auth\/sign-in\?.*return=%2Fadmin%2Faudit/);
});

test('the first owner is made with the setup code, and a wrong code is refused', async () => {
  await signIn(admin, ADA);
  await expect(admin).toHaveURL(/\/auth\/setup$/);
  await expect(admin.getByText('ada@example.com')).toBeVisible();
  await admin.locator('#code').fill('not-the-code-0123456789012345678901234567890');
  await admin.getByRole('button', { name: 'Become the owner' }).click();
  await expect(admin.getByRole('heading', { name: 'Set up the first owner' })).toBeVisible();
  await admin.locator('#code').fill(env('E2E_SETUP_CODE'));
  await admin.getByRole('button', { name: 'Become the owner' }).click();
  await expect(admin).toHaveURL(/\/admin$/);
  await expect(admin.locator('main').getByText('Signed in as Ada Harbor')).toBeVisible();
  // The refused code was a 401 page: the browser logs that, which also shows the watcher sees the console.
  expect(adminWatch.problems.join('\n')).toContain('401');
  adminWatch.problems.length = 0;
});

test('sign-out ends the session, and signing in again works', async () => {
  await admin.getByRole('button', { name: 'Sign out' }).click();
  await expect(admin).toHaveURL(/\/auth\/sign-in\?notice=signed-out/);
  await admin.goto('/admin');
  await expect(admin).toHaveURL(/\/auth\/sign-in/);
  // An old provider login: the first sensitive action asks to sign in again.
  await signIn(admin, ADA, 3600);
  await expect(admin).toHaveURL(/\/account$/);
});

test('a sensitive page after an old sign-in asks for the provider again, then goes through', async () => {
  await admin.goto('/admin/instances/new');
  await expect(admin).toHaveURL(/\/auth\/reauth\?return=/);
  await expect(admin.getByText('Confirm it is you')).toBeVisible();
  await choose(ADA, 0);
  await admin.getByRole('link', { name: /Harbor Lane sign-in/ }).click();
  await expect(admin).toHaveURL(/\/admin\/instances\/new$/);
  await admin.locator('#name').fill('harbor');
  await admin.locator('#apiBase').fill('https://harbor-lane.mirakl.net');
  await admin.getByRole('button', { name: 'Add instance' }).click();
  await expect(admin.getByRole('heading', { name: 'Instance harbor' })).toBeVisible();
  await expect(admin.getByText('Created.')).toBeVisible();
});

test('an admin adds a credential and the server checks it first', async () => {
  await admin.goto('/admin/credentials/new');
  await admin.locator('#name').fill('operator');
  await admin.locator('#authKind').selectOption('bearer');
  await admin.locator('#secret').fill('a-wrong-key-0123456789');
  await admin.getByRole('button', { name: 'Check and save' }).click();
  await expect(admin.getByText('The instance did not accept that key')).toBeVisible();
  await admin.locator('#name').fill('operator');
  await admin.locator('#authKind').selectOption('bearer');
  await admin.locator('#secret').fill(env('E2E_OPERATOR_KEY'));
  await admin.getByRole('button', { name: 'Check and save' }).click();
  await expect(admin.getByRole('heading', { name: /operator/ })).toBeVisible();
  // The secret is never shown again.
  await expect(admin.locator('body')).not.toContainText(env('E2E_OPERATOR_KEY'));
});

async function addWorkspace(
  page: Page,
  o: { slug: string; name: string; mode: 'stored' | 'personal'; groups: string[] },
): Promise<void> {
  await page.goto('/admin/workspaces/new');
  await page.locator('#instance').selectOption({ label: 'harbor' });
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.locator('#slug').fill(o.slug);
  await page.locator('#name').fill(o.name);
  await page.locator('#mode').selectOption(o.mode);
  if (o.mode === 'stored') await page.locator('#credentialId').selectOption({ label: 'operator' });
  else await page.locator('#role').selectOption('seller');
  for (const g of o.groups) await page.locator(`#new-group-${g}`).check();
  await page.getByRole('button', { name: 'Add workspace' }).click();
  await expect(page.getByRole('heading', { name: `Workspace ${o.name}` })).toBeVisible();
}

test('an admin adds a shared workspace and a personal-keys workspace', async () => {
  await addWorkspace(admin, {
    slug: 'harbor',
    name: 'Harbor Lane Market',
    mode: 'stored',
    groups: ['core', 'orders', 'shops'],
  });
  await expect(admin.locator('dd code', { hasText: '/w/harbor/mcp' })).toBeVisible();
  await addWorkspace(admin, {
    slug: 'harbor-mine',
    name: 'Harbor Lane (my own key)',
    mode: 'personal',
    groups: ['core', 'orders'],
  });
  personalWorkspaceId = /wsp_[a-z0-9]+/.exec(admin.url())?.[0] ?? '';
  expect(personalWorkspaceId).not.toBe('');
});

test('an admin invites a member and grants access to one shop with the picker', async () => {
  await admin.goto('/admin/users/new');
  await admin.locator('#name').fill(GRACE.name);
  await admin.locator('#email').fill(GRACE.email);
  await admin.getByRole('button', { name: 'Add person' }).click();
  await expect(admin.getByRole('heading', { name: GRACE.name })).toBeVisible();

  await admin.goto('/admin/workspaces');
  await shoot(admin, 'workspaces');
  await admin.getByRole('link', { name: 'Harbor Lane Market' }).click();
  await admin.getByRole('link', { name: 'Add a person' }).click();
  await admin.locator('#email').fill(GRACE.email);
  await admin.getByRole('button', { name: 'Search' }).click();
  await expect(admin.getByText('Adding Grace Member')).toBeVisible();
  await expect(admin.getByLabel(/2001 - /)).toBeVisible();
  await admin.locator('#shop-2001').check();
  await admin.getByRole('button', { name: 'Add person' }).click();
  await expect(admin.getByRole('link', { name: GRACE.name }).or(admin.getByText(GRACE.email))).toBeVisible();

  // The same person on the personal workspace (no shop list: they use their own key there).
  await admin.goto('/admin/workspaces');
  await admin.getByRole('link', { name: 'Harbor Lane (my own key)' }).click();
  await admin.getByRole('link', { name: 'Add a person' }).click();
  await admin.locator('#email').fill(GRACE.email);
  await admin.getByRole('button', { name: 'Search' }).click();
  await admin.getByRole('button', { name: 'Add person' }).click();
  await expect(admin.getByText(GRACE.email)).toBeVisible();

  // The grant editor, as a guide picture.
  await admin.goto('/admin/workspaces');
  await admin.getByRole('link', { name: 'Harbor Lane Market' }).click();
  await admin.getByText(GRACE.email).locator('xpath=ancestor::tr//a').first().click();
  await expect(admin.locator('#shop-2001')).toBeChecked();
  await shoot(admin, 'grant-editor');
});

test('a stranger the admin did not invite is refused', async ({ browser }, testInfo) => {
  const ctx = await newContext(browser, testInfo);
  const page = await ctx.newPage();
  await signIn(page, MALLORY);
  await expect(page).toHaveURL(/\/auth\/sign-in\?notice=refused/);
  await expect(page.getByText('Sign-in was not completed.')).toBeVisible();
  await ctx.close();
});

test('the invited member signs in and sees their workspaces', async () => {
  await signIn(member, GRACE);
  await expect(member).toHaveURL(/\/account$/);
  await expect(member.getByRole('heading', { name: 'Connect a client' })).toBeVisible();
  await expect(member.getByRole('link', { name: /Harbor Lane Market/ })).toBeVisible();
  memberWatch.expectClean();
});

test('the member creates a device token on the connect page and it works against the workspace', async () => {
  await member.getByRole('link', { name: /Harbor Lane Market/ }).click();
  await expect(member).toHaveURL(/\/account\/connect\/harbor$/);
  await shoot(member, 'connect', 1000);
  await member.locator('input[name="name"]').fill('laptop');
  await member.getByRole('button', { name: /Create (a )?token|Create device token/i }).click();
  const token = member.locator('code', { hasText: /^mbd_/ }).first();
  await expect(token).toBeVisible();
  deviceToken = (await token.textContent())?.trim() ?? '';
  expect(deviceToken).toMatch(/^mbd_/);

  const client = new Client({ name: 'e2e', version: '0.0.0' });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`${env('E2E_BASE_URL')}/w/harbor/mcp`), {
      requestInit: { headers: { authorization: `Bearer ${deviceToken}` } },
    }),
  );
  const call = async (name: string, args: Record<string, unknown>) =>
    (await client.callTool({ name, arguments: args })) as {
      isError?: boolean;
      content: Array<{ text?: string }>;
    };
  const who = await call('whoami', {});
  expect(who.isError).not.toBe(true);
  expect(JSON.stringify(who)).toContain('connection check ok');
  // The grant lists shop 2001 only.
  const foreign = await call('search_orders', { shop_ids: [2002] });
  expect(foreign.isError).toBe(true);
  expect(JSON.stringify(foreign)).toContain('MB_SHOP_NOT_GRANTED');
  await client.close();
  memberWatch.expectClean();
});

test('the member stores their own key on the personal workspace', async () => {
  await member.goto('/account/keys');
  await expect(member.getByText('Harbor Lane (my own key)')).toBeVisible();
  await member.locator(`input[name="secret-${personalWorkspaceId}"]`).fill('shop-key-2001-9d8c7b6a5f4e3d2c');
  await member.getByRole('button', { name: 'Check and store' }).click();
  await expect(member.getByText('Saved.')).toBeVisible();
  await expect(member.getByRole('button', { name: 'Check and replace' })).toBeVisible();
  await expect(member.locator('body')).not.toContainText('shop-key-2001-9d8c7b6a5f4e3d2c');
  await shoot(member, 'my-keys');
  memberWatch.expectClean();
});

test('the admin reads the audit and exports it as CSV', async () => {
  await admin.goto('/admin/audit');
  await expect(admin.getByRole('heading', { name: 'Audit' })).toBeVisible();
  await expect(admin.getByRole('link', { name: 'token.create' }).first()).toBeVisible();
  await expect(admin.getByRole('link', { name: 'personal-key.set' }).first()).toBeVisible();
  await shoot(admin, 'audit', 1500);
  const download = admin.waitForEvent('download');
  await admin.getByRole('button', { name: 'Export CSV' }).click();
  const file = await download;
  expect(file.suggestedFilename()).toMatch(/\.csv$/);
  const path = await file.path();
  const { readFileSync } = await import('node:fs');
  const csv = readFileSync(path, 'utf8');
  expect(csv).toContain('token.create');
  expect(csv).not.toContain(deviceToken);
  expect(csv).not.toContain('shop-key-2001');
  adminWatch.problems.length = 0; // a CSV download is not a page; nothing to judge here
});

test('a POST without the CSRF token is refused, and a member is kept out of /admin', async () => {
  const r = await adminCtx.request.post('/admin/instances/new', {
    form: { name: 'sneaky' },
    maxRedirects: 0,
  });
  expect([403, 404, 405]).toContain(r.status());
  const noCsrf = await adminCtx.request.post('/admin/users', {
    form: { name: 'Eve', email: 'eve@example.com', role: 'owner' },
    maxRedirects: 0,
  });
  expect(noCsrf.status()).toBe(403);
  const wrong = await adminCtx.request.post('/admin/users', {
    form: { name: 'Eve', email: 'eve@example.com', role: 'owner', _csrf: 'not-the-token' },
    maxRedirects: 0,
  });
  expect(wrong.status()).toBe(403);
  const memberPost = await memberCtx.request.post('/account/keys/delete', { form: {}, maxRedirects: 0 });
  expect(memberPost.status()).toBe(403);

  const denied = await member.goto('/admin/users');
  expect(denied?.status()).toBe(403);
  await expect(member.getByRole('heading', { name: /not allowed|refused|forbidden/i })).toBeVisible();
  const csv = await memberCtx.request.post('/admin/audit.csv', { form: {}, maxRedirects: 0 });
  expect(csv.status()).toBe(403);
  // And Eve was not created.
  await admin.goto('/admin/users?q=eve');
  await expect(admin.getByText('eve@example.com')).toHaveCount(0);
  adminWatch.problems.length = 0;
  memberWatch.problems.length = 0;
});

test('the admin pages stay quiet in the console', async () => {
  for (const path of [
    '/admin',
    '/admin/instances',
    '/admin/credentials',
    '/admin/workspaces',
    '/admin/users',
    '/admin/tokens',
    '/admin/audit',
    '/admin/usage',
    '/account',
    '/account/devices',
    '/account/sessions',
  ]) {
    await admin.goto(path);
    await expect(admin.locator('main')).toBeVisible();
  }
  adminWatch.expectClean();
});

test('an owner ends every session, their own included', async () => {
  await admin.goto('/admin/users');
  await admin.locator('#end-all-sessions-confirm').check();
  // With JavaScript the dangerous form asks once more.
  admin.once('dialog', (d) => void d.accept());
  await admin.getByRole('button', { name: 'End every session' }).click();
  await expect(admin).toHaveURL(/\/auth\/sign-in\?notice=all-ended$/);
  await expect(admin.getByText('Every session on this server was ended')).toBeVisible();
  await member.goto('/account');
  await expect(member).toHaveURL(/\/auth\/sign-in/);
});
