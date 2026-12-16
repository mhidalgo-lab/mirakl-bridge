// SPDX-License-Identifier: Apache-2.0
// The fake identity provider behind a real HTTP server on a loopback port, for the browser suite and local trials
// (`MB_OIDC_ISSUER=http://127.0.0.1:<port>` with `MB_TEST_MODE=true`). Node-only test code. It reuses `FakeIdp`, so the
// discovery document, JWKS, token endpoint and PKCE checks are the same ones the unit tests exercise.
//   GET  /authorize          approves the chosen test person at once (a redirect back with a code), no form.
//   POST /__person           chooses who the next authorizations sign in: JSON {email, name?, sub?, authAgeSeconds?}.
// Invented people only (example.com addresses, the "Harbor Lane Market" world).
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { FakeIdp, type FakePerson } from '../packages/auth/test/harness/fake-idp.ts';

export interface FakeIdpServer {
  readonly issuer: string;
  readonly idp: FakeIdp;
  /** Chooses the person the next sign-ins approve. `authAgeSeconds`: how long ago they "logged in" at the provider. */
  setPerson(person: Omit<FakePerson, 'sub'> & { sub?: string }, authAgeSeconds?: number): void;
  close(): Promise<void>;
}

export async function serveFakeIdp(port = 0): Promise<FakeIdpServer> {
  // The issuer must be known before the first request, so bind first and build the fake after.
  let idp: FakeIdp | undefined;
  let person: FakePerson = { sub: 'sub-ada', email: 'ada@example.com', name: 'Ada Harbor' };
  let authAge = 0;
  const server = createServer(async (req, res) => {
    try {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      const body = Buffer.concat(chunks).toString('utf8');
      const url = new URL(req.url ?? '/', issuer);
      const method = req.method ?? 'GET';
      if (idp === undefined) throw new Error('not ready');
      if (url.pathname === '/__person' && method === 'POST') {
        const p = JSON.parse(body) as FakePerson & { authAgeSeconds?: number };
        setPerson(p, p.authAgeSeconds ?? 0);
        res.writeHead(204).end();
        return;
      }
      if (url.pathname === '/authorize' && method === 'GET') {
        const authTime = Math.floor(Date.now() / 1000) - authAge;
        const back = await idp.authorize(url.href, { ...person, authTime });
        res.writeHead(302, { location: back, 'cache-control': 'no-store' }).end();
        return;
      }
      const headers: Record<string, string> = {};
      for (const [k, v] of Object.entries(req.headers)) if (typeof v === 'string') headers[k] = v;
      const r = await idp.fetch(url.href, {
        method,
        headers,
        redirect: 'manual',
        ...(method === 'GET' ? {} : { body }),
      } as Parameters<FakeIdp['fetch']>[1]);
      res.writeHead(r.status, { 'content-type': r.headers.get('content-type') ?? 'application/json' });
      res.end(await r.text());
    } catch {
      res.writeHead(500, { 'content-type': 'text/plain' }).end('fake idp error');
    }
  });
  await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve));
  const issuer = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  idp = new FakeIdp({ issuer });
  const setPerson: FakeIdpServer['setPerson'] = (p, authAgeSeconds = 0) => {
    person = { sub: p.sub ?? `sub-${p.email}`, ...p };
    authAge = authAgeSeconds;
  };
  return {
    issuer,
    idp,
    setPerson,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
