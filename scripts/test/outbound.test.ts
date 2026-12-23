// SPDX-License-Identifier: Apache-2.0
// No redirect is ever followed (AGENTS.md rule 7; packages/core/src/outbound.ts). Every outbound request goes through
// a fetch that sets the redirect mode, so source code calls the platform's `fetch` only where listed here.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ROOT, repoFiles } from '../files.ts';

/** Files that call the global `fetch`, and why each is safe. */
const ALLOWED: Readonly<Record<string, string>> = {
  'packages/core/src/outbound.ts': 'the redirect policy itself',
  'packages/core/src/mirakl/client.ts': '`fetch` there is noRedirects(ctx.services.fetch)',
  'packages/core/src/telemetry/record.ts': '`fetch` there is the wrapped fetch it was given',
  'packages/core/src/telemetry/exporter.ts': '`fetch` there is noRedirects(deps.fetch)',
  'packages/http-app/src/oauth/index.ts': 'the client-metadata fetch sets redirect: manual on every request',
  'packages/http-app/src/panel/routes.ts': 'the identity fetch sets redirect: manual on every request',
  'apps/cli/src/serve/boot.ts': 'the identity fetch sets redirect: manual on every request',
  'apps/worker/src/boot.ts':
    'the platform fetch, wrapped by the app (noRedirects, identity and client-metadata fetch)',
  'packages/http-app/src/admin/bootstrap-link.ts': 'script of the bootstrap page, run in the browser',
  'packages/auth/src/identity/http.ts': 'the identity fetch itself: it sets redirect: manual',
};

/** A call of `fetch(...)` or `globalThis.fetch(...)`; not a method of another object, and not a method definition. */
const CALL = /(?:(?<![.\w$])|globalThis\.)fetch\(/;
const DEFINITION = /^\s*(?:async\s+)?fetch\([^)]*:\s|^\s*fetch\(url: /;

const callers = repoFiles()
  .filter((f) => /^(?:packages|apps)\/[^/]+\/src\/.*\.tsx?$/.test(f) && !f.endsWith('.generated.ts'))
  .filter((f) =>
    readFileSync(join(ROOT, f), 'utf8')
      .split('\n')
      .some((line) => !/^\s*(?:\/\/|\*|\/\*\*)/.test(line) && CALL.test(line) && !DEFINITION.test(line)),
  )
  .sort();

describe('outbound requests', () => {
  it('call the global fetch only in the reviewed places', () => {
    expect(callers.filter((f) => !(f in ALLOWED))).toEqual([]);
  });

  it('lists no file that no longer calls it', () => {
    expect(Object.keys(ALLOWED).filter((f) => !callers.includes(f))).toEqual([]);
  });

  it('keeps redirect: manual in the two fetches that wrap the platform fetch themselves', () => {
    for (const f of ['packages/auth/src/identity/http.ts', 'packages/auth/src/oauth/client-fetch.ts'])
      expect(readFileSync(join(ROOT, f), 'utf8'), f).toMatch(/redirect: 'manual'/);
  });
});
