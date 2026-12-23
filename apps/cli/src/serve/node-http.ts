// SPDX-License-Identifier: Apache-2.0
// A small `node:http` adapter for a fetch-style handler (Hono's `app.fetch`). Why not `@hono/node-server`: it swaps the
// process-global Request/Response for its own classes (our app and the MCP SDK build native ones, and the two do not mix),
// and it is a runtime dependency the server does not need for forty lines. This adapter keeps native objects, streams
// bodies both ways (MCP uses server-sent events), aborts the request signal when the client goes away, and hands the
// socket to the app as `env.incoming` so the client address comes from the connection, never from a header.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

export type FetchHandler = (
  request: Request,
  env: { incoming: IncomingMessage },
) => Response | Promise<Response>;

function plain(res: ServerResponse, status: number, text: string): void {
  if (res.headersSent) {
    res.destroy();
    return;
  }
  res.writeHead(status, {
    'content-type': 'text/plain; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    // Behind the TLS proxy these answers reach browsers over https; over plain http the header is ignored.
    'strict-transport-security': 'max-age=31536000; includeSubDomains',
    'content-security-policy': "default-src 'none'; frame-ancestors 'none'",
  });
  res.end(text);
}

/** The request URL: the Host header names the server for the app's own checks, which read the header itself. */
function requestUrl(req: IncomingMessage): URL | undefined {
  const target = req.url ?? '';
  if (!target.startsWith('/') || target.startsWith('//')) return undefined;
  try {
    return new URL(`http://${req.headers.host ?? 'localhost'}${target}`);
  } catch {
    return new URL(`http://localhost${target}`); // a malformed Host: the app answers 421 from the header
  }
}

/** `onError` hears a handler exception (never the request); the client gets a bare 500. */
export function createNodeServer(handler: FetchHandler, onError?: (error: unknown) => void): Server {
  return createServer(async (req, res) => {
    const url = requestUrl(req);
    if (url === undefined) return plain(res, 400, 'Bad request');
    const abort = new AbortController();
    res.on('close', () => {
      if (!res.writableFinished) abort.abort();
    });
    let request: Request;
    const method = req.method ?? 'GET';
    try {
      const headers = new Headers();
      for (let i = 0; i + 1 < req.rawHeaders.length; i += 2)
        headers.append(req.rawHeaders[i] as string, req.rawHeaders[i + 1] as string);
      const hasBody = method !== 'GET' && method !== 'HEAD';
      request = new Request(url, {
        method,
        headers,
        signal: abort.signal,
        ...(hasBody ? { body: Readable.toWeb(req) as ReadableStream<Uint8Array>, duplex: 'half' } : {}),
      } as RequestInit);
    } catch {
      // A header, method or URL the platform refuses: the client's fault; nothing of it is echoed.
      return plain(res, 400, 'Bad request');
    }
    try {
      const response = await handler(request, { incoming: req });
      const out: Array<[string, string]> = [];
      response.headers.forEach((value, name) => {
        if (name !== 'set-cookie') out.push([name, value]);
      });
      for (const cookie of response.headers.getSetCookie()) out.push(['set-cookie', cookie]);
      res.writeHead(response.status, out.flat());
      if (response.body === null || method === 'HEAD') {
        res.end();
        return;
      }
      await pipeline(Readable.fromWeb(response.body as import('node:stream/web').ReadableStream), res);
    } catch (error) {
      // The handler failed, or a stream was cut by either side: our fault unless the client went away.
      if (!abort.signal.aborted) onError?.(error);
      plain(res, 500, 'Internal error');
    }
  });
}
