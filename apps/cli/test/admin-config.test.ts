// SPDX-License-Identifier: Apache-2.0
// `admin config export|import` end to end: files of mode 0600 that are never overwritten or printed, the passphrase
// from standard input or the environment only, a dry run by default, and local databases only.
import {
  chmodSync,
  closeSync,
  fstatSync,
  linkSync,
  openSync,
  readdirSync,
  readFileSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FakeMirakl } from '../../../packages/core/test/harness/index.ts';
import { writePrivate } from '../src/admin/migrate.ts';
import { cli, OPERATOR_KEY, type Scratch, scratch, seed } from './cli-helpers.ts';
import { type FakeHttpServer, serveFake } from './fake-server.ts';

const PASS = 'harbor lane lighthouse 7';

/** Which file a name stands for and what it holds, from one open handle. */
function look(path: string): { inode: number; text: string } {
  const fd = openSync(path, 'r');
  try {
    return { inode: fstatSync(fd).ino, text: readFileSync(fd, 'utf8') };
  } finally {
    closeSync(fd);
  }
}

let upstream: FakeHttpServer;
let from: Scratch;
let to: Scratch;
beforeAll(async () => {
  upstream = await serveFake(new FakeMirakl());
  from = scratch(upstream.endpoint);
  to = scratch(upstream.endpoint, { PASS_VAR: PASS });
  await seed(from.env);
  const init = await cli(['admin', 'init', '--name', 'Ben', '--email', 'ben@harbor-lane.example'], to.env);
  expect(init.code).toBe(0);
  const user = ['admin', 'user', 'add', '--name', 'Grace Member', '--email', 'grace@harbor-lane.example'];
  expect((await cli(user, to.env)).code).toBe(0);
});
afterAll(async () => {
  await upstream.close();
  from.cleanup();
  to.cleanup();
});

const credentials = async (s: Scratch): Promise<unknown[]> =>
  (await cli(['admin', 'credential', 'list', '--json'], s.env)).json().items;

describe('admin config', () => {
  it('exports to a new 0600 file, imports with a dry run first, and prints no secret', async () => {
    const file = join(from.dir, 'config.json');
    const made = await cli(
      ['admin', 'config', 'export', '--out', file, '--include-secrets', '--passphrase-stdin'],
      from.env,
      `${PASS}\n`,
    );
    expect(made.code).toBe(0);
    if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600);
    const text = readFileSync(file, 'utf8');
    for (const s of [text, made.out, made.err]) {
      expect(s).not.toContain(OPERATOR_KEY);
      expect(s).not.toContain(PASS);
    }
    expect(made.out + made.err).not.toContain('"secret"');

    const args = ['admin', 'config', 'import', '--in', file, '--passphrase-env', 'PASS_VAR'];
    const dry = await cli(args, to.env);
    expect(dry.code).toBe(0);
    expect(dry.err).toMatch(/Dry run .*nothing was changed/);
    expect(dry.out).toMatch(/create grant grace@harbor-lane\.example on harbor/);
    expect(dry.out).toContain('apiBase: "https://harbor-lane.mirakl.net/api"');
    expect(dry.out).toContain('credential: "operator"');
    expect(dry.out).toContain('shops: "all"');
    expect(await credentials(to)).toEqual([]);

    expect(dry.out).toMatch(
      /--allow-wider-access.*\n\s+grant grace@harbor-lane\.example on harbor: new, for all/,
    );
    const done = await cli([...args, '--apply', '--allow-wider-access', '--json'], to.env);
    expect(done.code).toBe(0);
    expect(done.json().applied).toBe(true);
    expect(done.err).toMatch(/credential validate/);
    expect(await credentials(to)).toHaveLength(1);
    for (const r of [dry, done]) expect(r.out + r.err).not.toContain(OPERATOR_KEY);
    // The imported secret opens under this server's key and works against the instance.
    const check = await cli(['admin', 'credential', 'validate', 'operator', '--json'], to.env);
    expect(check.json().validation.status).toBe('ok');
  });

  it('never overwrites without --force, and keeps 0600 when it does', async () => {
    const file = join(from.dir, 'existing.json');
    writeFileSync(file, 'keep me');
    chmodSync(file, 0o644);
    const args = ['admin', 'config', 'export', '--out', file];
    const refused = await cli(args, from.env);
    expect(refused.code).toBe(2);
    expect(readFileSync(file, 'utf8')).toBe('keep me');
    const forced = await cli([...args, '--force'], from.env);
    expect(forced.code).toBe(0);
    expect(forced.out).toMatch(/without secrets/);
    if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600);
  });

  it('prints values of a file and of the database safely, and asks for the wider-access flag', async () => {
    const file = join(from.dir, 'hostile.json');
    await cli(['admin', 'config', 'export', '--out', file, '--force'], from.env);
    const doc = JSON.parse(readFileSync(file, 'utf8'));
    doc.workspaces[0].name = 'Evil\u202e\u009b\u200bname';
    doc.grants.push({ ...doc.grants[0], email: 'x\u001b[2J@harbor-lane.example' });
    writeFileSync(file, JSON.stringify(doc));
    const args = ['admin', 'config', 'import', '--in', file];
    for (const more of [[], ['--json'], ['--update']]) {
      const r = await cli([...args, ...more], to.env);
      expect(r.code, r.err).toBe(0);
      // biome-ignore lint/suspicious/noControlCharactersInRegex: none of them may reach the terminal
      expect(r.out + r.err).not.toMatch(/[\u001b\u009b\u200b\u202e]/);
      expect(r.out).toContain('\\u202e');
    }
    // `to` holds the credential by now: a new workspace on it needs the flag.
    doc.workspaces.push({ ...doc.workspaces[0], slug: 'second', name: 'Second' });
    writeFileSync(file, JSON.stringify(doc));
    const refused = await cli([...args, '--apply'], to.env);
    expect(refused.code).toBe(1);
    expect(refused.err).toMatch(/--allow-wider-access[\s\S]*workspace second/);
    const done = await cli([...args, '--apply', '--allow-wider-access'], to.env);
    expect(done.code).toBe(0);
    expect(done.out).toMatch(/create workspace second/);
  });

  it('refuses to write over the database, by name or through a link', async () => {
    const db = from.env['MB_DATABASE'] as string;
    const soft = join(from.dir, 'soft.json');
    const hard = join(from.dir, 'hard.json');
    const ahead = join(from.dir, 'ahead.json');
    symlinkSync(db, soft);
    linkSync(db, hard);
    symlinkSync(`${db}-journal`, ahead);
    const before = readFileSync(db);
    for (const out of [db, `${db}-wal`, `${db}-shm`, `${from.dir}/./bridge.db`, soft, hard, ahead])
      for (const command of [['config', 'export'], ['export']]) {
        const r = await cli(['admin', ...command, '--out', out, '--force'], from.env);
        expect(r.code, `${command.join(' ')} ${out}`).toBe(2);
        expect(r.err).toMatch(/is the database/);
      }
    expect(readFileSync(db).subarray(0, 16)).toEqual(before.subarray(0, 16));
    expect((await cli(['admin', 'user', 'list'], from.env)).code).toBe(0);
  });

  it('replaces a file only by renaming a complete one over it', async () => {
    const file = join(from.dir, 'replaced.json');
    writeFileSync(file, 'old');
    const inode = look(file).inode;
    const other = join(from.dir, 'other-name.json');
    linkSync(file, other);
    for (const command of [['config', 'export'], ['export']]) {
      const r = await cli(['admin', ...command, '--out', file, '--force'], from.env);
      expect(r.code).toBe(0);
    }
    // A new file took the name: the old one was never written into, and no temporary file is left.
    const replaced = look(file);
    expect(replaced.inode).not.toBe(inode);
    expect(readFileSync(other, 'utf8')).toBe('old');
    expect(readdirSync(from.dir).filter((f) => f.endsWith('.tmp'))).toEqual([]);
    // A write that fails leaves the file that was there.
    expect(() => writePrivate(file, 7 as never, true, () => undefined, undefined)).toThrow(/could not be/);
    expect(look(file)).toEqual(replaced);
    expect(readdirSync(from.dir).filter((f) => f.endsWith('.tmp'))).toEqual([]);
  });

  it('takes the passphrase from stdin or the environment only, and checks the arguments', async () => {
    const file = join(from.dir, 'refused.json');
    const base = ['admin', 'config', 'export', '--out', file];
    for (const [args, pattern] of [
      [[...base, '--include-secrets', `--passphrase=${PASS}`], /never read from the command line/],
      [[...base, '--include-secrets'], /needs a passphrase/],
      [[...base, '--passphrase-env', 'PASS_VAR'], /only used with/],
      [['admin', 'config', 'export', '--out', '-'], /needs --out/],
      [[...base, '--remote'], /local database only/],
      [['admin', 'config', 'import', '--in', from.dir], /regular file|could not be read/],
      [['admin', 'config', 'frobnicate'], /export or import/],
    ] as const) {
      const r = await cli(args, from.env);
      expect(r.code, args.join(' ')).toBe(2);
      expect(r.err).toMatch(pattern);
      expect(r.err + r.out).not.toContain(PASS);
    }
    const remote = await cli(base, {
      ...from.env,
      MB_ADMIN_URL: 'https://x.example',
      MB_ADMIN_TOKEN: 'mba_x',
    });
    expect(remote.err).toMatch(/local database only/);
    const weak = await cli([...base, '--include-secrets', '--passphrase-stdin'], from.env, 'too short\n');
    expect(weak.code).toBe(1);
    expect(weak.err).toMatch(/too short/);
    expect(() => statSync(file)).toThrow();
  });
});
