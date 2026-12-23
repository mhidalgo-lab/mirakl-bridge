// SPDX-License-Identifier: Apache-2.0
// The node:http adapter: 500 for a handler that throws (logged without the request), 400 only for what the platform refuses.

import { type IncomingHttpHeaders, request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, describe, expect, it } from 'vitest';
import { createNodeServer } from '../src/serve/node-http.ts';

const errors: unknown[] = [];
const server = createNodeServer(
  (req) => {
    if (new URL(req.url).pathname === '/boom') throw new Error('secret-in-error-xyz');
    return new Response('fine');
  },
  (e) => errors.push(e),
);
await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
afterAll(() => server.close());
const port = (server.address() as AddressInfo).port;

function raw(
  path: string,
  headers: Record<string, string> = {},
): Promise<{ status: number; body: string; headers: IncomingHttpHeaders }> {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path, headers }, (res) => {
      let body = '';
      res.on('data', (c) => (body += c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body, headers: res.headers }));
    });
    req.on('error', reject);
    req.end();
  });
}

describe('node-http', () => {
  it('answers 500, without detail, when the handler throws, and reports the error', async () => {
    const r = await raw('/boom');
    expect(r.status).toBe(500);
    expect(r.body).not.toContain('secret-in-error-xyz');
    expect(errors).toHaveLength(1);
  });
  it('answers 400 for a request target that is not an origin-form path', async () => {
    const r = await raw('//evil.example/x');
    expect(r.status).toBe(400);
    // The adapter's own answers carry the closed headers too (ASVS 3.4).
    expect(r.headers['x-content-type-options']).toBe('nosniff');
    expect(r.headers['strict-transport-security']).toContain('max-age=31536000');
    expect(r.headers['content-security-policy']).toContain("frame-ancestors 'none'");
  });
  it('serves a normal request', async () => {
    expect(await raw('/ok')).toMatchObject({ status: 200, body: 'fine' });
  });
});
