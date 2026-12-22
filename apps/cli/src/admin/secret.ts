// SPDX-License-Identifier: Apache-2.0
// Where a secret may come from: one line of standard input (no echo on a terminal) or a named environment variable.
// Never argv. The value is handed to the caller and not kept anywhere here.
import type { Env } from '../config.ts';
import { UsageError } from './args.ts';

export interface SecretInput {
  readonly stdin?: boolean | undefined;
  readonly env?: string | undefined;
}

export interface TtyLike extends NodeJS.ReadableStream {
  readonly isTTY?: boolean;
  setRawMode?(mode: boolean): unknown;
}

const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;

function readLine(stdin: TtyLike, prompt: (text: string) => void, label: string): Promise<string> {
  const tty = stdin.isTTY === true && typeof stdin.setRawMode === 'function';
  return new Promise((resolve, reject) => {
    let text = '';
    /** Every exit (Enter, end of input, Ctrl-C, error) leaves no listener behind and stdin paused and cooked. */
    const cleanup = (): void => {
      stdin.removeListener('data', onData);
      stdin.removeListener('end', finish);
      stdin.removeListener('error', fail);
      if (tty) {
        stdin.setRawMode?.(false);
        prompt('\n');
      }
      (stdin as { pause?: () => void }).pause?.();
    };
    const fail = (error: Error): void => {
      cleanup();
      reject(error);
    };
    const finish = (): void => {
      cleanup();
      resolve(text.replace(/\r?\n[\s\S]*$/, '').replace(/\r$/, ''));
    };
    const onData = (chunk: Buffer | string): void => {
      const s = chunk.toString('utf8');
      if (tty) {
        // Raw mode: no echo. Backspace edits, Ctrl-C aborts, Enter ends.
        for (const ch of s) {
          if (ch === '\u0003') {
            fail(new UsageError('Cancelled.'));
            return;
          }
          if (ch === '\r' || ch === '\n') {
            finish();
            return;
          }
          if (ch === '\u007f' || ch === '\b') text = text.slice(0, -1);
          else text += ch;
        }
        return;
      }
      text += s;
      if (/\n/.test(text)) finish();
    };
    stdin.on('data', onData);
    stdin.on('end', finish);
    stdin.on('error', fail);
    if (tty) {
      prompt(`${label} (input is hidden): `);
      stdin.setRawMode?.(true);
    }
    (stdin as { resume?: () => void }).resume?.();
  });
}

/**
 * Reads the secret from the source the flags name; refuses when none or both are given. `noun` names it in messages
 * and in the flags (`--<noun>-stdin`, `--<noun>-env`).
 */
export async function readSecret(
  input: SecretInput,
  env: Env,
  stdin: TtyLike | undefined,
  prompt: (text: string) => void,
  noun: 'secret' | 'passphrase' = 'secret',
): Promise<string> {
  const label = noun === 'secret' ? 'Secret' : 'Passphrase';
  if (input.stdin === true && input.env !== undefined)
    throw new UsageError(`Give the ${noun} with --${noun}-stdin or --${noun}-env, not both.`);
  let value: string | undefined;
  if (input.env !== undefined) {
    if (!ENV_NAME.test(input.env))
      throw new UsageError(`--${noun}-env takes the NAME of an environment variable, not the ${noun}.`);
    value = env[input.env];
    // The argument is not repeated: `--secret-env "$TOKEN"` puts the secret itself there.
    if (value === undefined || value.trim() === '')
      throw new UsageError(
        `--${noun}-env: the environment variable it names is not set. It takes the NAME of a variable, not the ${noun}.`,
      );
  } else if (input.stdin === true) {
    if (stdin === undefined) throw new UsageError(`--${noun}-stdin needs standard input.`);
    value = await readLine(stdin, prompt, label);
    if (value.trim() === '') throw new UsageError(`No ${noun} was read from standard input.`);
  } else {
    throw new UsageError(
      `A ${noun} is needed: pass --${noun}-stdin (type or pipe it) or --${noun}-env NAME (read it from that environment variable).`,
    );
  }
  return value.trim();
}

/** One visible line of input for a yes/no question (echo stays on). Resolves to false at end of input. */
export function askYes(stdin: TtyLike, prompt: (text: string) => void, question: string): Promise<boolean> {
  return new Promise((resolve) => {
    let text = '';
    const done = (answer: boolean): void => {
      stdin.removeListener('data', onData);
      stdin.removeListener('end', onEnd);
      stdin.removeListener('error', onEnd);
      (stdin as { pause?: () => void }).pause?.();
      resolve(answer);
    };
    const onEnd = (): void => done(false);
    const onData = (chunk: Buffer | string): void => {
      text += chunk.toString('utf8');
      if (/\n/.test(text)) done(/^\s*y(?:es)?\s*$/i.test(text.split('\n')[0] as string));
    };
    stdin.on('data', onData);
    stdin.on('end', onEnd);
    stdin.on('error', onEnd);
    prompt(`${question} [y/N] `);
    (stdin as { resume?: () => void }).resume?.();
  });
}
