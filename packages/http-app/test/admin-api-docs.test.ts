// SPDX-License-Identifier: Apache-2.0
// docs/reference/admin-api.md against the server: the endpoints, who they are for, and the refusals of the rules that
// combine inputs (docs/reference/input-rules.md).
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app.ts';
import { mkAdmin, setup } from './admin-harness.ts';

const PREFIX = '/admin/api/v1';
const read = (path: string): string => readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8');
const reference = read('../../../docs/reference/admin-api.md');
const rules = read('../../../docs/reference/input-rules.md');

/** Each `### `METHOD /path`` section of the reference. */
const sections = [...reference.matchAll(/^### `([A-Z]+) (\/\S*)`\n\nRole: ([^.]+)\./gm)].map((m) => ({
  endpoint: `${m[1]} ${m[2]}`,
  method: m[1] as string,
  path: m[2] as string,
  role: m[3] as string,
}));

describe('the admin API reference', () => {
  it('lists every route of the admin API, and no other', async () => {
    const h = await setup();
    const served = new Set(
      createApp(h.deps)
        .routes.filter((r) => r.method !== 'ALL' && r.path.startsWith(`${PREFIX}/`))
        .map((r) => `${r.method} ${r.path.slice(PREFIX.length)}`),
    );
    const documented = sections.map((s) => s.endpoint);
    expect(new Set(documented).size, 'an endpoint is documented twice').toBe(documented.length);
    expect(
      [...served].filter((e) => !documented.includes(e)),
      'Undocumented routes: add to docs/reference/admin-api.md a section "### `METHOD /path`" (the path as registered, ' +
        'without /admin/api/v1), a blank line and "Role: admin." or "Role: owner.", then fields, errors and an example',
    ).toEqual([]);
    expect(
      documented.filter((e) => !served.has(e)),
      'docs/reference/admin-api.md documents routes the server does not register',
    ).toEqual([]);
  });

  it('says "owner" exactly where an admin is refused outright', async () => {
    const h = await setup();
    const admin = await mkAdmin(h);
    const id = `usr_${'a'.repeat(26)}`;
    for (const s of sections) {
      if (s.role.startsWith('none')) continue;
      const path = s.path.replaceAll(/:[a-z]+/g, id);
      const body = s.method === 'GET' || s.method === 'DELETE' ? undefined : {};
      const reply = await h.call(admin.token, s.method, path, body);
      // `POST /users/:id/unbind` and the like refuse an admin only for some targets: the text says which.
      expect(reply.status === 403, `${s.endpoint} answered ${reply.status}`).toBe(s.role === 'owner');
    }
  });

  it('shows the refusals of the rules that combine fields', () => {
    const root = new URL('../src/admin/', import.meta.url);
    const problems = new Set<string>();
    for (const file of readdirSync(root)) {
      const source = readFileSync(new URL(file, root), 'utf8');
      for (const m of source.matchAll(/\binvalid\(\s*'[A-Za-z]+',\s*(?:'([^'\n]+)'|"([^"\n]+)")/g))
        problems.add((m[1] ?? m[2]) as string);
      for (const m of source.matchAll(/code: 'custom', path: \['[A-Za-z]+'\], message: '([^'\n]+)'/g))
        problems.add(m[1] as string);
    }
    // One field against the server's own policy, not a combination.
    for (const single of [
      'the instance URL must not contain credentials, a query or a fragment',
      'the instance host could not be resolved',
      'the instance host resolves to a private address',
    ])
      problems.delete(single);
    expect(problems.size).toBeGreaterThan(20);
    for (const problem of problems) expect(rules, problem).toContain(problem);
  });
});
