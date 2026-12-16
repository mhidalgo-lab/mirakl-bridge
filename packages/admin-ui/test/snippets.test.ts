// SPDX-License-Identifier: Apache-2.0
// Each snippet is parsed back the way its client reads it (P4-06): the Claude Code command line into argv, every other
// one as JSON with the top-level keys that client documents, and the URL and the header are checked where it looks.
import { describe, expect, it } from 'vitest';
import {
  CLIENT_IDS,
  clientSnippets,
  type SnippetInput,
  serverName,
  TOKEN_PLACEHOLDER,
} from '../src/index.ts';

const input: SnippetInput = {
  name: serverName('harbor-lane'),
  url: 'https://team.example.test/w/harbor-lane/mcp',
  token: 'mbd_testtoken-for-snippets_only-not-a-real-one-000',
};
const snip = (id: (typeof CLIENT_IDS)[number], i: SnippetInput = input): string => {
  const found = clientSnippets(i).find((s) => s.id === id);
  if (found === undefined) throw new Error(id);
  return found.code;
};

/** A POSIX-shell-like split: whitespace separates words, double and single quotes group, `\` + newline continues. */
function argv(line: string): string[] {
  const out: string[] = [];
  let cur = '';
  let open = false;
  let quote: '"' | "'" | undefined;
  const flush = () => {
    if (open) out.push(cur);
    cur = '';
    open = false;
  };
  for (let i = 0; i < line.length; i++) {
    const ch = line[i] as string;
    if (quote === undefined && ch === '\\' && line[i + 1] === '\n') {
      i++;
      continue;
    }
    if (quote === undefined && /\s/.test(ch)) flush();
    else if (quote === undefined && (ch === '"' || ch === "'")) {
      quote = ch;
      open = true;
    } else if (ch === quote) quote = undefined;
    else {
      cur += ch;
      open = true;
    }
  }
  expect(quote, 'unterminated quote').toBeUndefined();
  flush();
  return out;
}

describe('client snippets', () => {
  it('has one snippet for each client, with its own label and place', () => {
    const all = clientSnippets(input);
    expect(all.map((s) => s.id)).toEqual([...CLIENT_IDS]);
    expect(new Set(all.map((s) => s.label)).size).toBe(all.length);
    for (const s of all) expect(s.where.length).toBeGreaterThan(10);
  });

  it('Claude Code: `claude mcp add --transport http <name> <url> --header "Authorization: Bearer <token>"`', () => {
    const words = argv(snip('claude-code'));
    expect(words).toEqual([
      'claude',
      'mcp',
      'add',
      '--transport',
      'http',
      'mirakl-harbor-lane',
      input.url,
      '--header',
      `Authorization: Bearer ${input.token}`,
    ]);
  });

  it('Claude Desktop: mcpServers entry that runs mcp-remote with the URL and the header from env', () => {
    const cfg = JSON.parse(snip('claude-desktop'));
    expect(Object.keys(cfg)).toEqual(['mcpServers']);
    const entry = cfg.mcpServers['mirakl-harbor-lane'];
    expect(entry.command).toBe('npx');
    expect(entry.args.slice(0, 3)).toEqual(['-y', 'mcp-remote', input.url]);
    expect(entry.args[3]).toBe('--header');
    // The header argument has no space; the value with "Bearer " is in env and referenced by name.
    expect(entry.args[4]).toBe('Authorization:${MB_AUTH}');
    expect(entry.args[4]).not.toMatch(/\s/);
    expect(entry.env).toEqual({ MB_AUTH: `Bearer ${input.token}` });
    expect(entry.args.join(' ')).not.toContain(input.token);
  });

  it('VS Code: top-level servers, type http, url and headers', () => {
    const cfg = JSON.parse(snip('vscode'));
    expect(Object.keys(cfg)).toEqual(['servers']);
    expect(cfg.servers['mirakl-harbor-lane']).toEqual({
      type: 'http',
      url: input.url,
      headers: { Authorization: `Bearer ${input.token}` },
    });
  });

  it('Cursor: top-level mcpServers, url and headers', () => {
    const cfg = JSON.parse(snip('cursor'));
    expect(Object.keys(cfg)).toEqual(['mcpServers']);
    expect(cfg.mcpServers['mirakl-harbor-lane']).toEqual({
      url: input.url,
      headers: { Authorization: `Bearer ${input.token}` },
    });
  });

  it('Windsurf: top-level mcpServers, serverUrl and headers', () => {
    const cfg = JSON.parse(snip('windsurf'));
    expect(Object.keys(cfg)).toEqual(['mcpServers']);
    expect(cfg.mcpServers['mirakl-harbor-lane']).toEqual({
      serverUrl: input.url,
      headers: { Authorization: `Bearer ${input.token}` },
    });
  });

  it('generic: the URL and one Authorization header', () => {
    expect(JSON.parse(snip('generic'))).toEqual({
      url: input.url,
      headers: { Authorization: `Bearer ${input.token}` },
    });
  });

  it('the token appears exactly where the client reads it, and a placeholder never looks like a token', () => {
    for (const s of clientSnippets({ ...input, token: TOKEN_PLACEHOLDER })) {
      expect(s.code, s.id).toContain(TOKEN_PLACEHOLDER);
      expect(s.code, s.id).not.toContain('mbd_');
    }
    for (const s of clientSnippets(input)) expect(s.code.split(input.token).length - 1, s.id).toBe(1);
  });

  it('server names are safe in a shell word and in JSON', () => {
    expect(serverName('a-b-9')).toBe('mirakl-a-b-9');
    expect(serverName('x"; rm -rf /')).toMatch(/^[A-Za-z0-9-]+$/);
    expect(serverName('a'.repeat(100)).length).toBeLessThanOrEqual(48);
  });
});
