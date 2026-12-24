// SPDX-License-Identifier: Apache-2.0
// Security event logging (P9-13) and the plain-http refusal (ADR-0038): every refusal leaves a line, a known person
// also a row, and neither grows with the number of attempts. ADR-0040: the second copy of the audit log.
import { createLogger } from '@mirakl-bridge/core';
import type { AuditRecord, NewAuditRecord, Storage } from '@mirakl-bridge/storage';
import { openSqliteStorage } from '@mirakl-bridge/storage-sqlite';
import { Hono } from 'hono';
import { describe, expect, it, vi } from 'vitest';
import { createRouter } from '../src/admin/api.ts';
import { auditLogLine, createApp } from '../src/index.ts';
import { createLineThrottle } from '../src/line-throttle.ts';
import { createSecurityLog, type KnownRefusal } from '../src/security-log.ts';
import { setup } from './admin-harness.ts';
import { harness, PUBLIC_URL, rpc } from './helpers.ts';
import { exchange, grant, refresh, scene } from './oauth-harness.ts';
import { ADA, type Panel, panel } from './panel-harness.ts';

const MIN = 60_000;

interface Line {
  readonly level: string;
  readonly msg: string;
  readonly [field: string]: unknown;
}

const lines = (logs: readonly string[]): Line[] => logs.map((l) => JSON.parse(l) as Line);
const events = (logs: readonly string[], event: string): Line[] =>
  lines(logs).filter((l) => l['event'] === event);
const rows = async (storage: Storage, action: string): Promise<AuditRecord[]> =>
  (await storage.audit.list({ limit: 100 })).items.filter((r) => r.action === action);

async function member(p: Panel) {
  await p.user('owner@example.com', 'owner');
  const user = await p.user('ada@example.com', 'member');
  const b = p.browser();
  await b.signIn('oidc', ADA);
  return { b, user };
}

describe('Host and Origin refusals', () => {
  it('leave one warn line a minute however many, with nothing of the request, and no database write', async () => {
    const h = await harness();
    const before = (await h.storage.audit.list({ limit: 100 })).items.length;
    for (let i = 0; i < 25; i++) {
      await h.request(`https://evil-${i}.test/w/x/mcp`, { method: 'POST' });
      await h.request('/w/x/mcp', { method: 'POST', headers: { origin: `https://bad-${i}.test` } });
    }
    for (const event of ['host', 'origin']) {
      expect(events(h.logs, event), event).toHaveLength(1);
      expect(events(h.logs, event)[0]?.level).toBe('warn');
    }
    expect(h.logs.join('\n')).not.toMatch(/evil-|bad-/);
    expect((await h.storage.audit.list({ limit: 100 })).items).toHaveLength(before);
    h.clock.advance(MIN);
    await h.request('https://evil.test/w/x/mcp', { method: 'POST' });
    expect(events(h.logs, 'host')).toHaveLength(2);
  });

  it('write nothing for a request that is accepted', async () => {
    const h = await harness();
    await h.request('/healthz');
    await h.request('/nothing', { headers: { origin: PUBLIC_URL } });
    expect(lines(h.logs).filter((l) => l.level === 'warn')).toEqual([]);
  });
});

describe('the throttle of a known person’s refusals', () => {
  const refusal = (userId: string, more: Partial<KnownRefusal> = {}): KnownRefusal => ({
    action: 'role.refused',
    kind: 'auth',
    userId,
    errorCode: 'MB_FORBIDDEN',
    requestId: 'r',
    ...more,
  });
  const people = async () => {
    const h = await harness();
    const s = await h.seed();
    const other = await h.storage.users.create(
      { name: 'Bo', email: 'bo@example.com', role: 'member' },
      h.clock.now(),
    );
    return { h, one: s.userId, two: other.id, tokenId: s.tokenId };
  };

  it('writes one row for two processes on one storage', async () => {
    const { h, one } = await people();
    await createSecurityLog(h.deps).refused(refusal(one), 'refused');
    await createSecurityLog(h.deps).refused(refusal(one), 'refused');
    expect(await rows(h.storage, 'role.refused')).toHaveLength(1);
    expect(events(h.logs, 'role.refused')).toHaveLength(2);
  });

  it('is apart for each person, admin token and route of a role refusal, not for a CSRF route', async () => {
    const { h, one, two, tokenId } = await people();
    const log = createSecurityLog(h.deps);
    await log.refused(refusal(one), 'refused', { route: '/a' });
    await log.refused(refusal(two), 'refused', { route: '/a' });
    await log.refused(refusal(one), 'refused', { route: '/b' });
    await log.refused(refusal(one, { tokenId }), 'refused', { route: '/a' });
    expect(await rows(h.storage, 'role.refused')).toHaveLength(4);
    expect(events(h.logs, 'role.refused')).toHaveLength(4);
    const csrf = refusal(one, { action: 'csrf.refused' });
    await log.refused(csrf, 'refused', { route: '/a' });
    await log.refused(csrf, 'refused', { route: '/b' });
    expect(await rows(h.storage, 'csrf.refused')).toHaveLength(1);
  });

  it('says on the next line how many it held back', async () => {
    const { h, one } = await people();
    const log = createSecurityLog(h.deps);
    for (let i = 0; i < 4; i++) await log.refused(refusal(one), 'refused');
    for (let i = 0; i < 3; i++) log.anonymous('host', 'refused');
    h.clock.advance(MIN);
    await log.refused(refusal(one), 'refused');
    log.anonymous('host', 'refused');
    expect(events(h.logs, 'role.refused').map((l) => l['suppressed'])).toEqual([undefined, 3]);
    expect(events(h.logs, 'host').map((l) => l['suppressed'])).toEqual([undefined, 2]);
  });
});

describe('a refusal that cannot be recorded', () => {
  const broken = () => Promise.reject(new Error('down'));

  it('is answered the same in the panel, whether the counter or the row fails', async () => {
    for (const part of ['counter', 'row'] as const) {
      const p = await panel();
      const { b } = await member(p);
      const { limits, audit } = p.storage;
      const hit = limits.hit.bind(limits);
      const spy =
        part === 'counter'
          ? vi
              .spyOn(limits, 'hit')
              .mockImplementation((key, ...rest) => (key.startsWith('sev:') ? broken() : hit(key, ...rest)))
          : vi.spyOn(audit, 'append').mockImplementation(broken);
      expect((await b.fetch('/admin/audit')).status, part).toBe(403);
      expect(spy, part).toHaveBeenCalled();
      spy.mockRestore();
      expect(await rows(p.storage, 'role.refused'), part).toEqual([]);
    }
  });

  it('is answered the same by the admin API to a token that may no longer read', async () => {
    const h = await setup();
    const admin = await h.storage.users.create(
      { name: 'Adm', email: 'adm@example.com', role: 'admin' },
      h.clock.t,
    );
    const made = await h.call(h.ownerToken, 'POST', '/tokens', {
      kind: 'admin',
      userId: admin.id,
      name: 'adm',
    });
    await h.storage.users.update(admin.id, { role: 'member' });
    const { limits, audit } = h.storage;
    const hit = limits.hit.bind(limits);
    const counter = vi
      .spyOn(limits, 'hit')
      .mockImplementation((key, ...rest) => (key.startsWith('sev:') ? broken() : hit(key, ...rest)));
    expect((await h.call(made.json.token, 'GET', '/users')).status).toBe(401);
    counter.mockRestore();
    h.clock.t += MIN;
    const append = vi.spyOn(audit, 'append').mockImplementation(broken);
    expect((await h.call(made.json.token, 'GET', '/users')).status).toBe(401);
    expect(append).toHaveBeenCalled();
    append.mockRestore();
  });
});

describe('panel refusals of a signed-in person', () => {
  it('a role refusal leaves one line and one row a minute, naming the route and not the typed path', async () => {
    const p = await panel();
    const { b, user } = await member(p);
    for (let i = 0; i < 10; i++) expect((await b.fetch('/admin/audit')).status).toBe(403);
    expect(events(p.logs, 'role.refused')).toEqual([
      expect.objectContaining({ level: 'warn', userId: user.id, required: 'admin', route: '/admin/audit' }),
    ]);
    const found = await rows(p.storage, 'role.refused');
    expect(found).toEqual([
      expect.objectContaining({
        kind: 'auth',
        outcome: 'refused',
        userId: user.id,
        errorCode: 'MB_FORBIDDEN',
      }),
    ]);
    p.clock.advance(MIN);
    await b.fetch('/admin/audit');
    expect(await rows(p.storage, 'role.refused')).toHaveLength(2);
  });

  it('a wrong CSRF token on sign-out leaves a line and a row, without the token', async () => {
    const p = await panel();
    const { b, user } = await member(p);
    for (let i = 0; i < 5; i++)
      expect(
        (await b.fetch('/auth/sign-out', { method: 'POST', form: { _csrf: 'attacker-text' } })).status,
      ).toBe(403);
    expect(events(p.logs, 'csrf.refused')).toEqual([
      expect.objectContaining({ level: 'warn', userId: user.id }),
    ]);
    expect(await rows(p.storage, 'csrf.refused')).toEqual([
      expect.objectContaining({ outcome: 'refused', userId: user.id }),
    ]);
    expect(p.logs.join('\n')).not.toContain('attacker-text');
  });

  it('a wrong CSRF token on a guarded screen is refused and recorded; a right one is not', async () => {
    const p = await panel();
    await p.user('ada@example.com', 'owner');
    const b = p.browser();
    await b.signIn('oidc', ADA);
    const csrf = /name="_csrf" value="([^"]+)"/.exec((await b.fetch('/account')).text)?.[1] ?? '';
    expect((await b.fetch('/admin/audit.csv', { method: 'POST', form: { _csrf: csrf } })).status).toBe(200);
    expect(await rows(p.storage, 'csrf.refused')).toEqual([]);
    expect((await b.fetch('/admin/audit.csv', { method: 'POST', form: {} })).status).toBe(403);
    expect(events(p.logs, 'csrf.refused')[0]).toMatchObject({ route: '/admin/audit.csv' });
    expect(await rows(p.storage, 'csrf.refused')).toHaveLength(1);
  });

  it('a wrong CSRF token on the consent page is recorded', async () => {
    const { p } = await scene();
    const b = p.browser();
    await b.signIn('oidc', ADA);
    const res = await b.fetch('/oauth/authorize', { method: 'POST', form: { _csrf: 'wrong' } });
    expect(res.status).toBe(403);
    expect(await rows(p.storage, 'csrf.refused')).toHaveLength(1);
  });
});

describe('admin API refusals', () => {
  it('name the person behind a real token that may no longer read; the answer is that of an unknown token', async () => {
    const h = await setup();
    const admin = await h.storage.users.create(
      { name: 'Adm', email: 'adm@example.com', role: 'admin' },
      h.clock.t,
    );
    const made = await h.call(h.ownerToken, 'POST', '/tokens', {
      kind: 'admin',
      userId: admin.id,
      name: 'adm',
    });
    const token = made.json.token as string;
    expect((await h.call(token, 'GET', '/users')).status).toBe(200);
    expect(await rows(h.storage, 'admin.access.refused')).toEqual([]);
    await h.storage.users.update(admin.id, { role: 'member' });
    const refused = await h.call(token, 'GET', '/users');
    const unknown = await h.call(`mba_${'a'.repeat(43)}`, 'GET', '/users');
    expect([refused.status, refused.json]).toEqual([401, unknown.json]);
    for (let i = 0; i < 5; i++) await h.call(token, 'GET', '/users');
    expect(await rows(h.storage, 'admin.access.refused')).toEqual([
      expect.objectContaining({ kind: 'auth', outcome: 'refused', userId: admin.id, tokenId: made.json.id }),
    ]);
    const said = events(h.logs, 'admin.access.refused');
    expect(said).toEqual([expect.objectContaining({ level: 'warn', userId: admin.id, route: '/users' })]);
    expect(h.logs.join('\n')).not.toContain(token);
  });

  it('a read the role does not allow leaves a line and a throttled row named after the resource', async () => {
    // No read of the API is owner-only today; the frame records one that is.
    const h = await setup();
    const admin = await h.storage.users.create(
      { name: 'Adm', email: 'adm@example.com', role: 'admin' },
      h.clock.t,
    );
    const made = await h.call(h.ownerToken, 'POST', '/tokens', {
      kind: 'admin',
      userId: admin.id,
      name: 'adm',
    });
    const app = new Hono();
    createRouter(app, h.deps, h.services).route('GET', '/secrets/:id', { ownerOnly: true }, async () => ({
      body: {},
    }));
    for (let i = 0; i < 5; i++) {
      const res = await app.request('/secrets/attacker-text', {
        headers: { authorization: `Bearer ${made.json.token}` },
      });
      expect(res.status).toBe(403);
    }
    expect(await rows(h.storage, 'secrets.read')).toEqual([
      expect.objectContaining({
        kind: 'admin',
        outcome: 'refused',
        userId: admin.id,
        errorCode: 'MB_FORBIDDEN',
      }),
    ]);
    expect(events(h.logs, 'secrets.read')).toEqual([
      expect.objectContaining({ level: 'warn', route: '/secrets/:id' }),
    ]);
  });
});

describe('a successful MCP authentication that calls no tool', () => {
  it('is logged once per token and ten minutes, without the token, and writes no row', async () => {
    const h = await harness();
    const s = await h.seed();
    for (let i = 0; i < 5; i++)
      expect((await h.mcp(`/w/${s.slug}/mcp`, s.token, rpc('tools/list'))).status).toBe(200);
    const said = () => lines(h.logs).filter((l) => l.msg === 'authenticated');
    expect(said()).toEqual([
      expect.objectContaining({ level: 'info', userId: s.userId, authId: s.tokenId, workspace: s.slug }),
    ]);
    expect(h.logs.join('\n')).not.toContain(s.token);
    expect((await h.storage.audit.list({ limit: 100 })).items).toEqual([]);
    h.clock.advance(10 * MIN);
    await h.mcp(`/w/${s.slug}/mcp`, s.token, rpc('ping'));
    expect(said()).toHaveLength(2);
  });

  it('is not said for a tool call, which has its own row, nor for a refused token', async () => {
    const h = await harness();
    const s = await h.seed();
    await h.mcp(`/w/${s.slug}/mcp`, s.token, rpc('tools/call', { name: 'whoami', arguments: {} }));
    await h.mcp(`/w/${s.slug}/mcp`, `${s.token}x`, rpc('tools/list'));
    expect(lines(h.logs).filter((l) => l.msg === 'authenticated')).toEqual([]);
  });
});

describe('OAuth token refresh', () => {
  it('leaves at most one row per device and hour, and answers when the row cannot be counted', async () => {
    const { p } = await scene();
    const b = p.browser();
    await b.signIn('oidc', ADA);
    let token = String((await exchange(p, await grant(b))).json['refresh_token']);
    const rotate = async () => {
      const res = await refresh(p, token);
      expect(res.status).toBe(200);
      token = String(res.json['refresh_token']);
    };
    for (let i = 0; i < 4; i++) await rotate();
    expect(await rows(p.storage, 'oauth.refresh')).toHaveLength(1);
    p.clock.advance(60 * MIN);
    await rotate();
    expect(await rows(p.storage, 'oauth.refresh')).toHaveLength(2);
    p.clock.advance(60 * MIN);
    const { limits } = p.storage;
    const hit = limits.hit.bind(limits);
    const spy = vi
      .spyOn(limits, 'hit')
      .mockImplementation((key, ...rest) =>
        key.startsWith('rf:') ? Promise.reject(new Error('down')) : hit(key, ...rest),
      );
    await rotate();
    spy.mockRestore();
    expect(await rows(p.storage, 'oauth.refresh')).toHaveLength(2);
  });

  it('leaves a row for a rotation, none for a grace repeat', async () => {
    const { p } = await scene();
    const b = p.browser();
    await b.signIn('oidc', ADA);
    const issued = await exchange(p, await grant(b));
    const refreshToken = String(issued.json['refresh_token']);
    const next = await refresh(p, refreshToken);
    expect(next.status).toBe(200);
    expect(await rows(p.storage, 'oauth.refresh')).toEqual([
      expect.objectContaining({ kind: 'auth', outcome: 'ok', userId: expect.any(String) }),
    ]);
    expect((await refresh(p, refreshToken)).status).toBe(200); // grace
    expect(await rows(p.storage, 'oauth.refresh')).toHaveLength(1);
    expect((await p.everything()).includes(refreshToken)).toBe(false);
  });
});

describe('a trusted proxy reports plain http', () => {
  const marked = async (options: { publicUrl?: string; on?: boolean } = {}) => {
    const h = await harness(
      options.publicUrl === undefined ? {} : { config: { publicUrl: options.publicUrl } },
    );
    const s = await h.seed();
    const app = createApp({ ...h.deps, reportsPlainHttp: () => options.on ?? true });
    const base = options.publicUrl ?? PUBLIC_URL;
    return { h, s, call: (path: string, init?: RequestInit) => app.request(`${base}${path}`, init) };
  };

  it('answers API, MCP, OAuth and browser paths with an error, never a redirect', async () => {
    const { h, s, call } = await marked();
    for (const [method, path] of [
      ['POST', `/w/${s.slug}/mcp`],
      ['GET', '/admin/api/v1/users'],
      ['POST', '/oauth/token'],
      ['GET', '/.well-known/oauth-authorization-server'],
      ['GET', '/'],
      ['GET', '/admin'],
      ['GET', '/auth/sign-in'],
      ['GET', '/assets/panel.css'],
    ] as const) {
      const res = await call(path, { method, headers: { authorization: `Bearer ${s.token}` } });
      expect(res.status, path).toBe(421);
      expect(res.headers.get('location'), path).toBeNull();
      const body = (await res.json()) as { error: { code: string; hint: string } };
      expect(body.error.code).toBe('MB_HOST_REFUSED');
      expect(body.error.hint).toContain('X-Forwarded-Proto');
    }
    expect((await h.storage.audit.list({ limit: 100 })).items).toEqual([]);
    const said = events(h.logs, 'plain-http');
    expect(said).toHaveLength(1);
    expect(said[0]?.msg).toContain('proxy_set_header X-Forwarded-Proto $scheme');
  });

  it('leaves /healthz alone', async () => {
    const { call } = await marked();
    expect((await call('/healthz')).status).toBe(200);
  });

  it('changes nothing when the proxy says nothing, or when the public URL is http', async () => {
    const silent = await marked({ on: false });
    expect((await silent.call(`/w/${silent.s.slug}/mcp`, { method: 'POST' })).status).toBe(401);
    const plain = await marked({ publicUrl: 'http://mcp.example.test' });
    expect((await plain.call(`/w/${plain.s.slug}/mcp`, { method: 'POST' })).status).toBe(401);
  });
});

describe('the second copy of the audit log', () => {
  it('writes every stored row as a line, batched and guarded ones included, and no row that was not stored', async () => {
    const written: string[] = [];
    const logger = createLogger({ level: 'info', sink: (line) => void written.push(line) });
    const storage = openSqliteStorage(':memory:', { onAudit: auditLogLine(logger) });
    const h = await harness({ storage });
    const s = await h.seed();
    const row: NewAuditRecord = {
      at: h.clock.now(),
      kind: 'tool',
      action: 'whoami',
      outcome: 'ok',
      userId: s.userId,
      tokenId: s.tokenId,
      argNames: ['shop_id'],
    };
    await h.storage.audit.append(row);
    // A batch with its audit row.
    await h.storage.tokens.revoke(s.tokenId, h.clock.now(), {
      audit: { at: h.clock.now(), kind: 'admin', action: 'token.revoke', outcome: 'ok' },
    });
    // A guarded write of a record that is gone stores no row.
    await h.storage.instances
      .delete('ins_aaaaaaaaaaaaaaaaaaaaaaaaaa', {
        audit: { at: h.clock.now(), kind: 'admin', action: 'instance.delete', outcome: 'ok' },
      })
      .catch(() => undefined);
    const stored = (await h.storage.audit.list({ limit: 100 })).items;
    const copied = lines(written).filter((l) => l.msg === 'audit');
    expect(copied.map((l) => l['action']).sort()).toEqual(stored.map((r) => r.action).sort());
    expect(copied.find((l) => l['action'] === 'whoami')).toMatchObject({
      at: new Date(h.clock.now()).toISOString(),
      userId: s.userId,
      authId: s.tokenId,
      argNames: ['shop_id'],
    });
    expect(written.join('\n')).not.toContain('REDACTED');
  });

  it('has no line for a guarded row that the database did not add', async () => {
    const written: NewAuditRecord[] = [];
    const storage = openSqliteStorage(':memory:', { onAudit: (row) => void written.push(row) });
    await storage.migrate();
    const owner = await storage.users.create({ name: 'O', email: 'o@example.com', role: 'owner' }, 1);
    await expect(
      storage.users.update(
        owner.id,
        { role: 'member' },
        { keepOneOwner: true, audit: { at: 1, kind: 'admin', action: 'user.update', outcome: 'ok' } },
      ),
    ).rejects.toThrow();
    expect(written).toEqual([]);
  });

  it('cannot fail the write', async () => {
    const storage = openSqliteStorage(':memory:', {
      onAudit: () => {
        throw new Error('no');
      },
    });
    await storage.migrate();
    await expect(
      storage.audit.append({ at: 1, kind: 'admin', action: 'x', outcome: 'ok' }),
    ).resolves.toMatchObject({ action: 'x' });
  });
});

describe('the line of a refused MCP request', () => {
  const said = (logs: readonly string[]) => lines(logs).filter((l) => l.msg === 'request refused');

  it('writes a workspace name from the URL only when it is one', async () => {
    const h = await harness();
    const token = `mbd_${'Ab1_'.repeat(10)}xyz`;
    for (const slug of [token, 'evil\u202e\u0085\u2028name', 'a'.repeat(41)]) {
      h.clock.advance(MIN);
      await h.request(`/w/${encodeURIComponent(slug)}/mcp`, { method: 'POST' });
    }
    expect(said(h.logs).map((l) => l['workspace'])).toEqual(['(invalid)', '(invalid)', '(invalid)']);
    const all = h.logs.join('\n');
    expect(all).not.toContain(token.slice(0, 12));
    expect(all).not.toMatch(/[\u0085\u202e\u2028]/);
    h.clock.advance(MIN);
    await h.request('/w/harbor-lane/mcp', { method: 'POST' });
    expect(said(h.logs).at(-1)?.['workspace']).toBe('harbor-lane');
  });

  it('is written once a minute per reason, and says how many it held back', async () => {
    const h = await harness();
    const s = await h.seed();
    for (let i = 0; i < 4; i++) await h.request(`/w/x${i}/mcp`, { method: 'POST' });
    expect(said(h.logs)).toHaveLength(1);
    expect(said(h.logs)[0]?.['suppressed']).toBeUndefined();
    // Another reason has its own line.
    await h.mcp(`/w/${s.slug}/mcp`, `mbd_${'a'.repeat(43)}`, rpc('ping'));
    expect(said(h.logs)).toHaveLength(2);
    h.clock.advance(MIN);
    await h.request('/w/x/mcp', { method: 'POST' });
    expect(said(h.logs).at(-1)?.['suppressed']).toBe(3);
  });

  it('is throttled for each client address by itself', async () => {
    const h = await harness();
    let address = '203.0.113.7';
    const app = createApp({ ...h.deps, clientAddress: () => address });
    const call = () => app.request(`${PUBLIC_URL}/w/x/mcp`, { method: 'POST' });
    await call();
    await call();
    address = '203.0.113.8';
    await call();
    expect(said(h.logs).map((l) => l['address'])).toEqual(['203.0.113.7', '203.0.113.8']);
  });
});

describe('an error of the MCP library that quotes the request', () => {
  it('reaches the log as printable ASCII only', async () => {
    const h = await harness();
    const s = await h.seed();
    const _meta = {
      'io.modelcontextprotocol/protocolVersion': '2099\u202e\u0085-01-01',
      'io.modelcontextprotocol/clientInfo': { name: 'c', version: '1' },
      'io.modelcontextprotocol/clientCapabilities': {},
    };
    await h.mcp(`/w/${s.slug}/mcp`, s.token, { jsonrpc: '2.0', id: 1, method: 'ping', params: { _meta } });
    const said = lines(h.logs).find((l) => l.msg === 'mcp handler error');
    expect(said?.['error']).toMatchObject({ message: 'Unsupported protocol version: 2099??-01-01' });
  });
});

describe('createLineThrottle', () => {
  it('holds a bounded number of keys: the oldest goes first', () => {
    const take = createLineThrottle({ now: () => 0 }, 2);
    expect([take('a'), take('b'), take('a')]).toEqual([0, 0, undefined]);
    expect(take('c')).toBe(0); // 'a' goes, with its count
    expect(take('b')).toBeUndefined();
    expect(take('a')).toBe(0);
  });
});
