// SPDX-License-Identifier: Apache-2.0
// The one-time first-owner link (ADR-0021): the page and its policy, single use, expiry, uniform refusal, the failure
// limit, and what is stored and logged.
import { hashToken } from '@mirakl-bridge/auth';
import { describe, expect, it } from 'vitest';
import { harness, PUBLIC_URL } from './helpers.ts';

const CODE = 'Zr3vXG0eQ1hT8mYk5uLw2nBa7cJdP9sFiOtHq4RxEoU';
const OTHER = 'Aa3vXG0eQ1hT8mYk5uLw2nBa7cJdP9sFiOtHq4RxEoU';

async function issue(h: Awaited<ReturnType<typeof harness>>, code = CODE, ttlMs = 3_600_000) {
  await h.storage.bootstrap.issue(await hashToken(code), h.clock.now() + ttlMs);
}

function post(h: Awaited<ReturnType<typeof harness>>, body: unknown, extra: Record<string, string> = {}) {
  return h.request('/admin/api/v1/bootstrap', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...extra },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

const person = { name: 'Ada Owner', email: 'ada@harbor-lane.example' };

describe('GET /admin/bootstrap', () => {
  it('is a self-contained page with a nonce-bound CSP and no external resource', async () => {
    const h = await harness();
    const res = await h.request('/admin/bootstrap');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toMatch(/^text\/html/);
    const csp = res.headers.get('content-security-policy') ?? '';
    const html = await res.text();
    const nonce = /script-src 'nonce-([A-Za-z0-9_-]+)'/.exec(csp)?.[1];
    expect(nonce).toBeDefined();
    expect(csp).toContain(`style-src 'nonce-${nonce}'`);
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("connect-src 'self'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).not.toContain('unsafe-inline');
    expect(csp).not.toContain('unsafe-eval');
    expect(html).toContain(`<script nonce="${nonce}">`);
    expect(html).not.toMatch(/(?:src|href)="https?:/);
    expect(html).not.toMatch(/<script(?![^>]*nonce)/);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('referrer-policy')).toBe('no-referrer');
    expect(res.headers.get('x-frame-options')).toBe('DENY');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
  });

  it('uses a new nonce every time and reads the code from the fragment only', async () => {
    const h = await harness();
    const a = await (await h.request('/admin/bootstrap')).text();
    const b = await (await h.request('/admin/bootstrap')).text();
    expect(/nonce="([^"]+)"/.exec(a)?.[1]).not.toBe(/nonce="([^"]+)"/.exec(b)?.[1]);
    expect(a).toContain('location.hash');
    expect(a).toContain('history.replaceState');
  });

  it('answers under the Host and Origin checks like every other route', async () => {
    const h = await harness();
    expect((await h.request('https://evil.test/admin/bootstrap')).status).toBe(421);
  });
});

describe('POST /admin/api/v1/bootstrap', () => {
  it('creates the first owner and an admin token that works, and only once', async () => {
    const h = await harness();
    await issue(h);
    const res = await post(h, { code: CODE, ...person }, { origin: PUBLIC_URL });
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.user.role).toBe('owner');
    expect(body.token).toMatch(/^mba_[A-Za-z0-9_-]{43}$/);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const me = await h.request('/admin/api/v1/me', { headers: { authorization: `Bearer ${body.token}` } });
    expect(me.status).toBe(200);
    // the code is spent
    expect(await h.storage.settings.get('bootstrap.code')).toBeUndefined();
    const again = await post(h, { code: CODE, name: 'Eve', email: 'eve@harbor-lane.example' });
    expect(again.status).toBe(401);
    expect(await h.storage.users.count('owner')).toBe(1);
  });

  it('stores only the hash and never logs or audits the code or the token', async () => {
    const h = await harness();
    await issue(h);
    expect(await h.storage.settings.get('bootstrap.code')).not.toContain(CODE);
    const res = await post(h, { code: CODE, ...person });
    const { token } = await res.json();
    const rows = await h.storage.audit.list({ limit: 100 });
    const dump = JSON.stringify(rows.items) + h.logs.join('\n');
    expect(dump).not.toContain(CODE);
    expect(dump).not.toContain(token);
    expect(rows.items.map((r) => r.action)).toEqual(
      expect.arrayContaining(['bootstrap.consume', 'owner.bootstrap', 'token.create']),
    );
  });

  it('answers wrong, expired, used, malformed codes and an existing owner with one identical refusal', async () => {
    const h = await harness();
    const refusals: string[] = [];
    const take = async (res: Response) => {
      expect(res.status).toBe(401);
      refusals.push(await res.text());
    };
    // no code issued at all
    await take(await post(h, { code: CODE, ...person }));
    // wrong code
    await issue(h);
    await take(await post(h, { code: OTHER, ...person }));
    // malformed code
    await take(await post(h, { code: 'short', ...person }));
    // expired
    h.clock.advance(3_600_001);
    await take(await post(h, { code: CODE, ...person }));
    // used
    await issue(h);
    expect((await post(h, { code: CODE, ...person })).status).toBe(201);
    await take(await post(h, { code: CODE, name: 'Eve', email: 'eve@harbor-lane.example' }));
    // owner exists, fresh code written later (for example by a stale setup run)
    await issue(h, OTHER);
    await take(await post(h, { code: OTHER, name: 'Mal', email: 'mal@harbor-lane.example' }));
    expect(await h.storage.users.count('owner')).toBe(1);
    expect(new Set(refusals).size).toBe(1);
    expect(refusals[0]).not.toContain(CODE);
  });

  it('does not spend the code on a bad name or email, and does not say whether the code is good', async () => {
    const h = await harness();
    await issue(h);
    const bad = await post(h, { code: CODE, name: '', email: 'nope' });
    expect(bad.status).toBe(400);
    const badWrongCode = await post(h, { code: OTHER, name: '', email: 'nope' });
    expect(badWrongCode.status).toBe(400);
    expect((await bad.text()).length).toBe((await badWrongCode.text()).length);
    expect((await post(h, { code: CODE, ...person })).status).toBe(201);
  });

  it('lets only one of two concurrent uses win', async () => {
    const h = await harness();
    await issue(h);
    const results = await Promise.all([
      post(h, { code: CODE, name: 'Ada', email: 'ada@harbor-lane.example' }),
      post(h, { code: CODE, name: 'Bob', email: 'bob@harbor-lane.example' }),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 401]);
    expect(await h.storage.users.count('owner')).toBe(1);
  });

  it('counts refusals toward the authentication-failure limit of the address', async () => {
    const h = await harness({ clientAddress: () => '203.0.113.9' });
    await issue(h);
    for (let i = 0; i < 6; i++) expect((await post(h, { code: OTHER, ...person })).status).toBe(401);
    const blocked = await post(h, { code: OTHER, ...person });
    expect(blocked.status).toBe(429);
    // the real code is refused too while the address is blocked
    expect((await post(h, { code: CODE, ...person })).status).toBe(429);
    h.clock.advance(120_000);
    expect((await post(h, { code: CODE, ...person })).status).toBe(201);
  });

  it('requires JSON, refuses unknown fields and a foreign origin', async () => {
    const h = await harness();
    await issue(h);
    const text = await h.request('/admin/api/v1/bootstrap', {
      method: 'POST',
      headers: { 'content-type': 'text/plain' },
      body: '{}',
    });
    expect(text.status).toBe(415);
    expect((await post(h, { code: CODE, ...person, role: 'owner', extra: 1 })).status).toBe(400);
    expect((await post(h, { code: CODE, ...person }, { origin: 'https://evil.test' })).status).toBe(403);
    expect((await post(h, '{not json')).status).toBe(400);
  });

  it('is all or nothing: a failure while creating the owner leaves the code usable and no owner behind', async () => {
    const h = await harness();
    await issue(h);
    // the email is taken by a member, so the owner insert fails inside the batch
    await h.storage.users.create(
      { name: 'Eve', email: 'ada@harbor-lane.example', role: 'member' },
      h.clock.now(),
    );
    const failed = await post(h, { code: CODE, ...person });
    expect(failed.status).toBeGreaterThanOrEqual(400);
    expect(await h.storage.users.count('owner')).toBe(0);
    expect(await h.storage.tokens.list()).toMatchObject({ items: [] });
    expect(await h.storage.settings.get('bootstrap.code')).toBeDefined();
    expect(
      (await h.storage.audit.list({ limit: 50 })).items.some((r) => r.action === 'bootstrap.consume'),
    ).toBe(false);
    const retry = await post(h, { code: CODE, name: 'Ada', email: 'ada2@harbor-lane.example' });
    expect(retry.status).toBe(201);
    expect(await h.storage.users.count('owner')).toBe(1);
    expect((await h.storage.tokens.list()).items).toHaveLength(1);
  });

  it('purges an expired code', async () => {
    const h = await harness();
    await issue(h);
    expect(await h.storage.bootstrap.purge(h.clock.now())).toBe(false);
    h.clock.advance(3_600_001);
    expect(await h.storage.bootstrap.purge(h.clock.now())).toBe(true);
    expect(await h.storage.settings.get('bootstrap.code')).toBeUndefined();
  });
});
