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

/** Where a string that opens at `start` ends (past its quote); at a line break or the end if it never does. */
function stringEnd(text: string, start: number): number {
  for (let i = start + 1; i < text.length; i++) {
    const ch = text[i];
    if (ch === '\\') i++;
    else if (ch === '"') return i + 1;
    else if (ch === '\n') return i;
  }
  return text.length;
}

/**
 * JSON with comments and trailing commas removed; strings are left as they are, line breaks are kept. One pass over
 * the text, so that no content can make it slow.
 */
export function stripJsonc(text: string): string {
  const out: string[] = [];
  /** The index in `out` of a comma that nothing but blanks and comments has followed. */
  let comma = -1;
  let i = 0;
  while (i < text.length) {
    const ch = text[i] as string;
    const next = text[i + 1];
    if (ch === '"') {
      const end = stringEnd(text, i);
      out.push(text.slice(i, end));
      comma = -1;
      i = end;
    } else if (ch === '/' && (next === '/' || next === '*')) {
      const found = next === '/' ? text.indexOf('\n', i + 2) : text.indexOf('*/', i + 2);
      const end = found === -1 ? text.length : next === '/' ? found : found + 2;
      for (let j = i; j < end; j++) out.push(text[j] === '\n' ? '\n' : ' ');
      i = end;
    } else {
      if (ch === ',') comma = out.length;
      else if (ch !== ' ' && ch !== '\t' && ch !== '\r' && ch !== '\n') {
        if (comma !== -1 && (ch === '}' || ch === ']')) out[comma] = ' ';
        comma = -1;
      }
      out.push(ch);
      i++;
    }
  }
  return out.join('');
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
