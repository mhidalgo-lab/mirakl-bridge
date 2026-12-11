// SPDX-License-Identifier: Apache-2.0
// The fake upstream behind a real HTTP server on loopback, for tests and the smoke script that drive the CLI as a
// child process (MB_TEST_ENDPOINT). Node-only: test code, outside the web-runtime sources. Requests to
// `<endpoint>/api/...` reach the fake instance and `<endpoint>/oauth/token` its authentication server.
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { FAKE_API_BASE, FAKE_TOKEN_URL, type FakeMirakl } from '../../../packages/core/test/harness/index.ts';

export interface FakeHttpServer {
  readonly endpoint: string;
  close(): Promise<void>;
}

export async function serveFake(fake: FakeMirakl): Promise<FakeHttpServer> {
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries(req.headers)) if (typeof v === 'string') headers[k] = v;
    const path = req.url ?? '/';
    const target = path.startsWith('/oauth/token')
      ? FAKE_TOKEN_URL
      : `${FAKE_API_BASE}${path.replace(/^\/api/, '')}`;
    const method = req.method ?? 'GET';
    const r = await fake.fetch(target, {
      method,
      headers,
      ...(method === 'GET' ? {} : { body: Buffer.concat(chunks).toString('utf8') }),
    });
    res.writeHead(r.status, { 'content-type': r.headers.get('content-type') ?? 'application/json' });
    res.end(await r.text());
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    endpoint: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
