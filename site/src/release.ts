// SPDX-License-Identifier: Apache-2.0
// What of this checkout is newer than the release it names. The release is the tag v<version>; while that tag does
// not exist yet (the release run creates it), the commit that last set the version stands in.
import { execFileSync } from 'node:child_process';

export interface Release {
  readonly ref: string;
  /** Repository paths that differ from the release, and whether the release had them at all. */
  readonly changed: ReadonlyMap<string, 'new' | 'changed'>;
  /** A file as the release had it. */
  readonly read: (path: string) => string;
}

export function release(root: string, version: string): Release {
  const git = (...args: string[]): string =>
    execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  if (git('rev-parse', '--is-shallow-repository') === 'true')
    throw new Error('The site needs the git history to mark what is newer than the release: fetch-depth: 0.');
  let ref: string;
  try {
    ref = git('rev-parse', '--verify', `refs/tags/v${version}^{commit}`);
  } catch {
    ref = git(
      'log',
      '-1',
      '--format=%H',
      '-G',
      'export const VERSION =',
      '--',
      'packages/core/src/version.ts',
    );
    if (ref === '') throw new Error(`No tag v${version} and no commit that set the version.`);
  }
  const changed = new Map<string, 'new' | 'changed'>();
  // Against the working tree, so a local build marks what is not committed too.
  for (const line of git('diff', '--name-status', '--no-renames', ref, '--', 'docs').split('\n')) {
    const [status, path] = line.split('\t');
    if (path !== undefined) changed.set(path, status === 'A' ? 'new' : 'changed');
  }
  for (const path of git('ls-files', '--others', '--exclude-standard', '--', 'docs').split('\n'))
    if (path !== '') changed.set(path, 'new');
  return { ref, changed, read: (path) => git('show', `${ref}:${path}`) };
}
