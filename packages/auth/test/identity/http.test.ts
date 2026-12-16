// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { createIdentityHttp, IdentityError, idpJson } from '../../src/index.ts';

const ok = (body = '{"a":1}', init: ResponseInit = {}) => new Response(body, init);

function make(
  answer: (url: string, init: RequestInit) => Response | Promise<Response>,
  over: Partial<Parameters<typeof createIdentityHttp>[0]> = {},
) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const http = createIdentityHttp({
    fetch: async (url, init) => {
      calls.push({ url, init });
      return answer(url, init);
    },
    allowLoopbackHttp: false,
    hosts: ['idp.example.com'],
    ...over,
  });
  return { http, calls };
}
const code = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
  } catch (e) {
    expect(e).toBeInstanceOf(IdentityError);
    return (e as IdentityError).code;
  }
  return 'resolved';
};

describe('the identity fetch', () => {
  it('calls an allowed https host with redirect: manual and a timeout signal', async () => {
    const { http, calls } = make(() => ok());
    expect(await idpJson(http, 'https://idp.example.com/x')).toEqual({ status: 200, body: { a: 1 } });
    expect(calls[0]?.init.redirect).toBe('manual');
    expect(calls[0]?.init.signal).toBeInstanceOf(AbortSignal);
  });

  it('refuses http, other hosts, credentials in the URL and non-URLs without calling out', async () => {
    const { http, calls } = make(() => ok());
    for (const url of [
      'http://idp.example.com/x',
      'https://other.example.com/x',
      'https://user:pw@idp.example.com/x',
      'https://idp.example.com.evil.example/x',
      'not a url',
      'ftp://idp.example.com/x',
      'http://127.0.0.1/x',
    ])
      expect(await code(http.fetch(url)), url).toBe('idp_unavailable');
    expect(calls).toHaveLength(0);
  });

  it('allows http to a loopback host only in test mode, and only when listed', async () => {
    const strict = make(() => ok(), { hosts: ['127.0.0.1:9100'] });
    expect(await code(strict.http.fetch('http://127.0.0.1:9100/x'))).toBe('idp_unavailable');
    const test = make(() => ok(), { hosts: ['127.0.0.1:9100'], allowLoopbackHttp: true });
    expect((await test.http.fetch('http://127.0.0.1:9100/x')).status).toBe(200);
    expect(await code(test.http.fetch('http://127.0.0.1:9101/x'))).toBe('idp_unavailable'); // another port
    expect(await code(test.http.fetch('http://example.org/x'))).toBe('idp_unavailable'); // http, not loopback
  });

  it('treats a redirect as a failure and does not follow it', async () => {
    const { http, calls } = make(
      () => new Response(null, { status: 302, headers: { location: 'https://evil.example/' } }),
    );
    expect(await code(http.fetch('https://idp.example.com/x'))).toBe('idp_unavailable');
    expect(calls).toHaveLength(1);
  });

  it('caps the answer at 1 MiB, by header and while streaming', async () => {
    const big = 'x'.repeat(1024 * 1024 + 1);
    expect(await code(make(() => ok(big)).http.fetch('https://idp.example.com/x'))).toBe('idp_unavailable');
    expect(
      await code(
        make(() => ok('{}', { headers: { 'content-length': String(2 * 1024 * 1024) } })).http.fetch(
          'https://idp.example.com/x',
        ),
      ),
    ).toBe('idp_unavailable');
    const stream = new ReadableStream<Uint8Array>({
      pull(c) {
        c.enqueue(new Uint8Array(64 * 1024));
      },
    });
    expect(await code(make(() => new Response(stream)).http.fetch('https://idp.example.com/x'))).toBe(
      'idp_unavailable',
    );
    const exactly = '{"p":"' + 'x'.repeat(1024 * 1024 - 10) + '"}';
    expect((await make(() => ok(exactly)).http.fetch('https://idp.example.com/x')).status).toBe(200);
  });

  it('gives up after the timeout', async () => {
    const { http } = make(
      (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
        }),
      { timeoutMs: 30 },
    );
    expect(await code(http.fetch('https://idp.example.com/x'))).toBe('idp_unavailable');
  });

  it('turns network errors and non-JSON answers into idp_unavailable', async () => {
    expect(
      await code(
        idpJson(
          make(() => {
            throw new TypeError('connect ECONNREFUSED 10.0.0.1');
          }).http,
          'https://idp.example.com/x',
        ),
      ),
    ).toBe('idp_unavailable');
    expect(await code(idpJson(make(() => ok('<html>')).http, 'https://idp.example.com/x'))).toBe(
      'idp_unavailable',
    );
  });

  it('asks the host hook about private addresses and refuses when it says so, or fails', async () => {
    const asked: string[] = [];
    const priv = make(() => ok(), {
      resolvesToPrivate: async (h) => {
        asked.push(h);
        return true;
      },
    });
    expect(await code(priv.http.fetch('https://idp.example.com/x'))).toBe('idp_unavailable');
    expect(asked).toEqual(['idp.example.com']);
    expect(priv.calls).toHaveLength(0);
    const broken = make(() => ok(), {
      resolvesToPrivate: async () => {
        throw new Error('dns down');
      },
    });
    expect(await code(broken.http.fetch('https://idp.example.com/x'))).toBe('idp_unavailable');
    const fine = make(() => ok(), { resolvesToPrivate: async () => false });
    expect((await fine.http.fetch('https://idp.example.com/x')).status).toBe(200);
  });

  it('allowHost widens the list for one more host', async () => {
    const { http } = make(() => ok());
    expect(await code(http.fetch('https://login.example.com/x'))).toBe('idp_unavailable');
    http.allowHost('Login.Example.com');
    expect((await http.fetch('https://login.example.com/x')).status).toBe(200);
  });

  it('never puts the response body in an error message', async () => {
    const { http } = make(() => ok('SECRET-CODE-IN-BODY <html>'));
    try {
      await idpJson(http, 'https://idp.example.com/x');
    } catch (e) {
      expect((e as Error).message).not.toContain('SECRET');
    }
  });
});
