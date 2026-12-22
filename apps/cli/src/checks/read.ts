// SPDX-License-Identifier: Apache-2.0
// Reading and parsing one client file. Its content is untrusted: size-capped, only regular files, and no parser message
// is ever passed on (they quote the text around the mistake, which may be a key).
import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { parse as parseToml, TomlError } from 'smol-toml';
import type { ConfigFile } from './locations.ts';

export type ReadResult =
  | { readonly kind: 'absent' }
  | { readonly kind: 'unreadable'; readonly why: string }
  | { readonly kind: 'broken'; readonly why: string }
  | { readonly kind: 'parsed'; readonly document: unknown };

async function readCapped(path: string, maxBytes: number): Promise<string | ReadResult> {
  // Non-blocking, so that a named pipe put in the file's place cannot hang the command.
  const handle = await open(path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
  try {
    const info = await handle.stat();
    if (!info.isFile()) return { kind: 'unreadable', why: 'not a regular file' };
    if (info.size > maxBytes) return { kind: 'unreadable', why: `larger than ${maxBytes} bytes` };
    const buffer = Buffer.alloc(maxBytes + 1);
    let length = 0;
    while (length < buffer.length) {
      const { bytesRead } = await handle.read(buffer, length, buffer.length - length, length);
      if (bytesRead === 0) break;
      length += bytesRead;
    }
    if (length > maxBytes) return { kind: 'unreadable', why: `larger than ${maxBytes} bytes` };
    return buffer.toString('utf8', 0, length);
  } finally {
    await handle.close();
  }
}

/** JSON with comments and trailing commas removed; strings are left as they are, line breaks are kept. */
export function stripJsonc(text: string): string {
  const skipped = /("(?:[^"\\\n]|\\.)*")|\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$)/g;
  const noComments = text.replace(skipped, (m, str: string | undefined) => str ?? m.replace(/[^\n]/g, ' '));
  return noComments.replace(
    /("(?:[^"\\\n]|\\.)*")|,(?=\s*[}\]])/g,
    (_m, str: string | undefined) => str ?? '',
  );
}

function lineOfJsonError(error: unknown, text: string): string {
  const message = error instanceof Error ? error.message : '';
  // Only digits are taken from the message.
  const line = /\(line (\d+) column \d+\)/.exec(message)?.[1];
  if (line !== undefined) return ` (line ${line})`;
  const position = /at position (\d+)/.exec(message)?.[1];
  if (position === undefined) return '';
  return ` (line ${text.slice(0, Number(position)).split('\n').length})`;
}

export async function readConfigFile(file: ConfigFile): Promise<ReadResult> {
  let text: string | ReadResult;
  try {
    text = await readCapped(file.path, file.maxBytes);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return { kind: 'absent' };
    return {
      kind: 'unreadable',
      why: code === 'EACCES' || code === 'EPERM' ? 'no permission' : 'read failed',
    };
  }
  if (typeof text !== 'string') return text;
  const body = text.replace(/^\uFEFF/, '');
  if (body.trim() === '') return { kind: 'parsed', document: {} };
  if (file.format === 'toml') {
    try {
      return { kind: 'parsed', document: parseToml(body, { maxDepth: 64 }) };
    } catch (error) {
      const line = error instanceof TomlError ? ` (line ${error.line})` : '';
      return { kind: 'broken', why: `not valid TOML${line}` };
    }
  }
  const source = file.format === 'jsonc' ? stripJsonc(body) : body;
  try {
    return { kind: 'parsed', document: JSON.parse(source) };
  } catch (error) {
    return { kind: 'broken', why: `not valid JSON${lineOfJsonError(error, source)}` };
  }
}
