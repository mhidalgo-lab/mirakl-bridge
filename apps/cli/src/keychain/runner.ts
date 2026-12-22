// SPDX-License-Identifier: Apache-2.0
// The one place the keychain code starts a process: no shell, an absolute path, an environment built by the caller
// (never ours as a whole), data on standard input, a timeout and an output cap (ADR-0027).
import { spawnSync } from 'node:child_process';

/** Long enough for a person to answer an unlock or permission prompt. */
export const COMMAND_TIMEOUT_MS = 60_000;
export const COMMAND_MAX_BYTES = 64 * 1024;

export interface CommandRequest {
  readonly file: string;
  readonly args: readonly string[];
  /** Standard input; the only way a secret goes to a child. */
  readonly input: string;
  readonly env: Readonly<Record<string, string>>;
  readonly cwd: string;
}

export interface CommandResult {
  /** Exit status; null when the process did not exit by itself. */
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
  /** Why the process could not be run to the end. */
  readonly failure?: 'missing' | 'timeout' | 'output' | 'other';
}

export type CommandRunner = (request: CommandRequest) => CommandResult;

const FAILURES: Record<string, CommandResult['failure']> = {
  ENOENT: 'missing',
  EACCES: 'missing',
  ETIMEDOUT: 'timeout',
  ENOBUFS: 'output',
};

export const spawnRunner: CommandRunner = (request) => {
  const result = spawnSync(request.file, [...request.args], {
    input: request.input,
    env: { ...request.env },
    cwd: request.cwd,
    shell: false,
    windowsHide: true,
    timeout: COMMAND_TIMEOUT_MS,
    killSignal: 'SIGKILL',
    maxBuffer: COMMAND_MAX_BYTES,
    encoding: 'utf8',
  });
  const code = (result.error as NodeJS.ErrnoException | undefined)?.code;
  return {
    status: result.status,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
    ...(result.error === undefined ? {} : { failure: FAILURES[code ?? ''] ?? 'other' }),
  };
};
