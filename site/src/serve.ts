// SPDX-License-Identifier: Apache-2.0
// Serves dist/ under the base path, as GitHub Pages does. For the checks and `pnpm --filter @mirakl-bridge/site preview`.
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BASE, DIST } from './paths.ts';

const TYPES: Readonly<Record<string, string>> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.wasm': 'application/wasm',
  '.woff2': 'font/woff2',
};

export async function serve(port = 0): Promise<{ url: string; close: () => void }> {
  const server = createServer(async (request, response) => {
    const path = decodeURIComponent(new URL(request.url ?? '/', 'http://local').pathname);
    const file = path.startsWith(BASE) ? normalize(join(DIST, path.slice(BASE.length))) : '';
    const target = file.endsWith(sep) ? `${file}index.html` : file;
    try {
      if (!target.startsWith(DIST)) throw new Error('outside');
      const body = await readFile(target);
      response
        .writeHead(200, { 'content-type': TYPES[extname(target)] ?? 'application/octet-stream' })
        .end(body);
    } catch {
      response.writeHead(404, { 'content-type': 'text/plain' }).end('not found');
    }
  });
  await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve));
  const address = server.address();
  const bound = typeof address === 'object' && address !== null ? address.port : port;
  return { url: `http://127.0.0.1:${bound}${BASE}`, close: () => void server.close() };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) console.log((await serve(4173)).url);
