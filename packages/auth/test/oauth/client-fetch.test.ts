// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { clientCacheTtlMs, createClientMetadataFetch } from '../../src/index.ts';

const ID = 'https://client.example.com/metadata.json';
const NOW = 1_800_000_000_000;
const MIN = 5 * 60_000;
const HOUR = 3_600_000;
const doc = { client_id: ID, client_name: 'Example', redirect_uris: ['https://client.example.com/cb'] };
const jsonHeaders = (extra: Record<string, string> = {}) => ({
  'content-type': 'application/json',
  ...extra,
});

type Handler = (url: string, init: RequestInit) => Promise<Response> | Response;
function setup(handler: Handler, opts: Partial<Parameters<typeof createClientMetadataFetch>[0]> = {}) {
  const calls: { url: string; init: RequestInit }[] = [];
  const f = createClientMetadataFetch({
    fetch: async (url, init) => {
      calls.push({ url, init });
      return handler(url, init);
    },
    testMode: false,
    ...opts,
  });
  return { f, calls };
}
const ok = (body: unknown = doc, headers: Record<string, string> = jsonHeaders()) =>
  new Response(JSON.stringify(body), { status: 200, headers });

describe('client metadata fetch', () => {
  it('fetches, validates and dates a document', async () => {
    const { f, calls } = setup(() => ok());
    const r = await f.fetchDocument(ID, NOW);
    expect(r).toEqual({
      ok: true,
      value: { name: 'Example', redirectUris: ['https://client.example.com/cb'], authMethod: 'none' },
      fetchedAt: NOW,
      staleAt: NOW + HOUR,
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(ID);
    expect(calls[0]?.init.redirect).toBe('manual');
    expect(calls[0]?.init.method).toBe('GET');
    expect(calls[0]?.init.signal).toBeInstanceOf(AbortSignal);
    expect(calls[0]?.init.credentials).toBe('omit');
  });

  it('refuses a malformed identifier without a request', async () => {
    const { f, calls } = setup(() => ok());
    for (const id of [
      'https://client.example.com',
      'http://client.example.com/x',
      'https://127.0.0.1/x',
      'x',
    ]) {
      expect(await f.fetchDocument(id, NOW)).toEqual({ ok: false, code: 'invalid_client_id' });
    }
    expect(calls).toHaveLength(0);
  });

  it('refuses a disallowed host before any request', async () => {
    let hooked = 0;
    const { f, calls } = setup(() => ok(), {
      allowedHosts: ['*.apps.example.org'],
      resolvesToPrivate: async () => {
        hooked++;
        return false;
      },
    });
    expect(await f.fetchDocument(ID, NOW)).toEqual({ ok: false, code: 'host_not_allowed' });
    expect(calls).toHaveLength(0);
    expect(hooked).toBe(0);
  });

  it('allows a listed host', async () => {
    const { f } = setup(() => ok(), { allowedHosts: ['client.example.com'] });
    expect((await f.fetchDocument(ID, NOW)).ok).toBe(true);
  });

  it('refuses private addresses, and a failing check, without a request', async () => {
    const seen: string[] = [];
    const priv = setup(() => ok(), {
      resolvesToPrivate: async (h) => {
        seen.push(h);
        return true;
      },
    });
    expect(await priv.f.fetchDocument(ID, NOW)).toEqual({ ok: false, code: 'private_address' });
    expect(priv.calls).toHaveLength(0);
    expect(seen).toEqual(['client.example.com']);
    const broken = setup(() => ok(), {
      resolvesToPrivate: async () => {
        throw new Error('dns down');
      },
    });
    expect(await broken.f.fetchDocument(ID, NOW)).toEqual({ ok: false, code: 'unreachable' });
    expect(broken.calls).toHaveLength(0);
  });

  it('treats every redirect as a failure', async () => {
    for (const status of [301, 302, 303, 307, 308]) {
      const { f, calls } = setup(
        () => new Response(null, { status, headers: { location: 'https://evil.example/x' } }),
      );
      expect(await f.fetchDocument(ID, NOW)).toEqual({ ok: false, code: 'redirected' });
      expect(calls).toHaveLength(1);
    }
  });

  it('refuses other statuses', async () => {
    for (const status of [204, 400, 404, 500, 503]) {
      const { f } = setup(
        () => new Response(status === 204 ? null : '{}', { status, headers: jsonHeaders() }),
      );
      expect(await f.fetchDocument(ID, NOW)).toEqual({ ok: false, code: 'bad_status' });
    }
  });

  it('requires a JSON content type', async () => {
    for (const ct of [
      undefined,
      'text/html',
      'text/plain',
      'application/xml',
      'application/jsonx',
      'image/png',
    ]) {
      const { f } = setup(
        () =>
          new Response(JSON.stringify(doc), {
            status: 200,
            headers: ct === undefined ? {} : { 'content-type': ct },
          }),
      );
      expect(await f.fetchDocument(ID, NOW), String(ct)).toEqual({ ok: false, code: 'bad_content_type' });
    }
    for (const ct of ['application/json; charset=utf-8', 'Application/JSON', 'application/client+json']) {
      const { f } = setup(() => ok(doc, { 'content-type': ct }));
      expect((await f.fetchDocument(ID, NOW)).ok, ct).toBe(true);
    }
  });

  it('caps the body with a content-length', async () => {
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>({
      pull(c) {
        c.enqueue(new Uint8Array(10));
      },
      cancel() {
        cancelled = true;
      },
    });
    const { f } = setup(
      () => new Response(body, { status: 200, headers: jsonHeaders({ 'content-length': '20000' }) }),
    );
    expect(await f.fetchDocument(ID, NOW)).toEqual({ ok: false, code: 'too_large' });
    expect(cancelled).toBe(true);
  });

  it('caps a streamed body that lies or has no length', async () => {
    let pulled = 0;
    const endless = () =>
      new ReadableStream<Uint8Array>({
        pull(c) {
          pulled++;
          c.enqueue(new Uint8Array(1024).fill(32));
        },
      });
    const noLength = setup(() => new Response(endless(), { status: 200, headers: jsonHeaders() }));
    expect(await noLength.f.fetchDocument(ID, NOW)).toEqual({ ok: false, code: 'too_large' });
    expect(pulled).toBeLessThan(40);
    const lying = setup(
      () => new Response(endless(), { status: 200, headers: jsonHeaders({ 'content-length': '10' }) }),
    );
    expect(await lying.f.fetchDocument(ID, NOW)).toEqual({ ok: false, code: 'too_large' });
  });

  it('accepts a document at the cap and refuses one byte more', async () => {
    const pad = (n: number) =>
      `{"client_id":"${ID}","redirect_uris":["https://client.example.com/cb"],"x":"${'a'.repeat(n)}"}`;
    const base = pad(0).length;
    const exact = pad(16384 - base);
    expect(exact.length).toBe(16384);
    const a = setup(() => new Response(exact, { status: 200, headers: jsonHeaders() }));
    expect((await a.f.fetchDocument(ID, NOW)).ok).toBe(true);
    const b = setup(() => new Response(`${exact} `, { status: 200, headers: jsonHeaders() }));
    expect(await b.f.fetchDocument(ID, NOW)).toEqual({ ok: false, code: 'too_large' });
  });

  it('refuses bad JSON, bad UTF-8 and bad documents', async () => {
    for (const body of ['', 'not json', '{"a":', '\u0000']) {
      const { f } = setup(() => new Response(body, { status: 200, headers: jsonHeaders() }));
      expect(await f.fetchDocument(ID, NOW), body).toEqual({ ok: false, code: 'invalid_json' });
    }
    const latin = setup(
      () => new Response(new Uint8Array([0x7b, 0xff, 0x7d]), { status: 200, headers: jsonHeaders() }),
    );
    expect(await latin.f.fetchDocument(ID, NOW)).toEqual({ ok: false, code: 'invalid_json' });
    const mismatch = setup(() => ok({ ...doc, client_id: `${ID}x` }));
    expect(await mismatch.f.fetchDocument(ID, NOW)).toEqual({ ok: false, code: 'client_id_mismatch' });
    const noUris = setup(() => ok({ client_id: ID }));
    expect(await noUris.f.fetchDocument(ID, NOW)).toEqual({ ok: false, code: 'invalid_redirect_uris' });
    const array = setup(() => ok([doc]));
    expect(await array.f.fetchDocument(ID, NOW)).toEqual({ ok: false, code: 'invalid_document' });
  });

  it('times out on a response that never comes, aborting the request', async () => {
    let signal: AbortSignal | undefined;
    const { f } = setup(
      (_u, init) => {
        signal = init.signal as AbortSignal;
        return new Promise<Response>(() => undefined);
      },
      { timeoutMs: 30 },
    );
    expect(await f.fetchDocument(ID, NOW)).toEqual({ ok: false, code: 'timeout' });
    expect(signal?.aborted).toBe(true);
  });

  it('times out on a body that stalls, even if fetch ignores its signal', async () => {
    const stalled = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(new TextEncoder().encode('{"client_id":'));
      },
    });
    const { f } = setup(() => new Response(stalled, { status: 200, headers: jsonHeaders() }), {
      timeoutMs: 30,
    });
    expect(await f.fetchDocument(ID, NOW)).toEqual({ ok: false, code: 'timeout' });
  });

  it('maps a network error to unreachable, without its message', async () => {
    const { f } = setup(() => {
      throw new TypeError('connect ECONNREFUSED secret-host');
    });
    const r = await f.fetchDocument(ID, NOW);
    expect(r).toEqual({ ok: false, code: 'unreachable' });
    expect(JSON.stringify(r)).not.toContain('secret');
  });

  it('never puts response text in a result', async () => {
    const { f } = setup(() => new Response('TOP-SECRET-BODY', { status: 500, headers: jsonHeaders() }));
    expect(JSON.stringify(await f.fetchDocument(ID, NOW))).not.toContain('TOP-SECRET');
    const bad = setup(() => new Response('TOP-SECRET-BODY', { status: 200, headers: jsonHeaders() }));
    expect(JSON.stringify(await bad.f.fetchDocument(ID, NOW))).not.toContain('TOP-SECRET');
  });

  it('allows a loopback http identifier only in test mode', async () => {
    const id = 'http://127.0.0.1:9100/client.json';
    const body = { client_id: id, redirect_uris: ['http://127.0.0.1/cb'] };
    const on = setup(() => ok(body), { testMode: true });
    expect((await on.f.fetchDocument(id, NOW)).ok).toBe(true);
    const off = setup(() => ok(body), { testMode: false });
    expect(await off.f.fetchDocument(id, NOW)).toEqual({ ok: false, code: 'invalid_client_id' });
    expect(off.calls).toHaveLength(0);
  });

  it('dates the record from Cache-Control', async () => {
    const stale = async (cc?: string) => {
      const { f } = setup(() => ok(doc, jsonHeaders(cc === undefined ? {} : { 'cache-control': cc })));
      const r = await f.fetchDocument(ID, NOW);
      return r.ok ? r.staleAt - NOW : undefined;
    };
    expect(await stale()).toBe(HOUR);
    expect(await stale('max-age=7200')).toBe(2 * HOUR);
    expect(await stale('no-store')).toBe(MIN);
  });
});

describe('clientCacheTtlMs', () => {
  it('bounds max-age to 5 minutes..24 hours', () => {
    expect(clientCacheTtlMs(null)).toBe(HOUR);
    expect(clientCacheTtlMs('')).toBe(HOUR);
    expect(clientCacheTtlMs('public')).toBe(HOUR);
    expect(clientCacheTtlMs('max-age=0')).toBe(MIN);
    expect(clientCacheTtlMs('max-age=60')).toBe(MIN);
    expect(clientCacheTtlMs('max-age=300')).toBe(MIN);
    expect(clientCacheTtlMs('max-age=600')).toBe(600_000);
    expect(clientCacheTtlMs('public, max-age=7200')).toBe(2 * HOUR);
    expect(clientCacheTtlMs('MAX-AGE=7200, Public')).toBe(2 * HOUR);
    expect(clientCacheTtlMs('max-age = 7200')).toBe(2 * HOUR);
    expect(clientCacheTtlMs('max-age="7200"')).toBe(2 * HOUR);
    expect(clientCacheTtlMs('max-age=86400')).toBe(24 * HOUR);
    expect(clientCacheTtlMs('max-age=999999999')).toBe(24 * HOUR);
    expect(clientCacheTtlMs('max-age=99999999999999999999')).toBe(HOUR); // not parsed: out of the digit limit
    expect(clientCacheTtlMs('max-age=-5')).toBe(HOUR);
    expect(clientCacheTtlMs('max-age=abc')).toBe(HOUR);
    expect(clientCacheTtlMs('max-age=1.5')).toBe(HOUR);
  });
  it('treats no-store and no-cache as the minimum, whatever else is there', () => {
    expect(clientCacheTtlMs('no-store')).toBe(MIN);
    expect(clientCacheTtlMs('no-cache')).toBe(MIN);
    expect(clientCacheTtlMs('max-age=86400, no-store')).toBe(MIN);
    expect(clientCacheTtlMs('no-cache, max-age=86400')).toBe(MIN);
  });
  it('uses the first max-age', () => {
    expect(clientCacheTtlMs('max-age=600, max-age=86400')).toBe(600_000);
  });
});
