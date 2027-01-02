// SPDX-License-Identifier: Apache-2.0
// What one server entry of a client file says, and what is wrong with it. Every message is made of our own words,
// names from fixed lists and names that match a strict pattern: a value from the file is never part of one.
import { ENV_KEYS, IGNORED_PREFIXES, SINGLE_CONNECTION_KEYS } from '../config.ts';
import type { ClientId } from './locations.ts';

export interface Finding {
  readonly level: 'problem' | 'warning';
  readonly message: string;
}

export interface Deprecation {
  readonly name: string;
  /** What to use instead, in words. */
  readonly instead: string;
}

/** Settings still accepted that will go away. None today: add one here when an ADR deprecates it. */
export const DEPRECATED_SETTINGS: readonly Deprecation[] = [];

export type EntryKind = 'local server' | 'team server';

/** No program, address or header is longer. Cutting keeps every pattern below fast on any content. */
const MAX_TEXT = 4096;
const cut = (text: string): string => text.slice(0, MAX_TEXT);

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => v !== null && typeof v === 'object' && !Array.isArray(v);
const obj = (v: unknown): Obj => (isObj(v) ? v : {});
const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);
const strings = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x) => typeof x === 'string').map(cut) : [];
/** An environment value as text. Objects and lists are not values: turning one into text could even throw. */
const scalar = (v: unknown): string | undefined =>
  typeof v === 'string' ? cut(v) : typeof v === 'number' || typeof v === 'boolean' ? String(v) : undefined;

/**
 * Our package, binary, script or image as a word of a command line. A folder that happens to be called mirakl-bridge
 * (an argument of some other server) is not one of these.
 */
const PACKAGE = /^mirakl-bridge(@[^\\/\s]+)?$/;
const BINARY = /(^|[\\/])mirakl-bridge(\.cmd|\.exe)?$/;
const SCRIPT =
  /[\\/](node_modules[\\/]\.bin[\\/]mirakl-bridge(\.cmd)?|mirakl-bridge[\\/].*index\.(m?js|ts))$/;
const IMAGE = /^(ghcr\.io\/[^\s]*\/mirakl-bridge([:@][^\s]+)?|([^\s/\\]+\/)*mirakl-bridge:[A-Za-z0-9._-]+)$/;
const ours = (word: string, index: number): boolean =>
  PACKAGE.test(word) || SCRIPT.test(word) || IMAGE.test(word) || (index === 0 && BINARY.test(word));
const WORKSPACE_PATH = /\/w\/[a-z0-9-]{1,40}\/mcp\/?$/;
/** A device, admin or refresh token of a team server, anywhere in a text. */
const SERVER_TOKEN = /mb[adr]_[A-Za-z0-9_-]{20,}/;
const SETTING_NAME = /^MB_[A-Z0-9_]{1,48}$/;
const CREDENTIALS = ['MB_API_KEY', 'MB_TOKEN', 'MB_OAUTH_CLIENT_SECRET'] as const;

/** A value that stands for something kept elsewhere, or a placeholder. `${X:-default}` carries its default. */
export function isReference(value: string): boolean {
  const v = value.trim();
  return (
    v === '' ||
    v.startsWith('keychain:') ||
    /^<[^<>]*>$/.test(v) ||
    (/^\$\{[^{}]*\}$/.test(v) && !/:-./.test(v)) ||
    /^\$[A-Za-z_][A-Za-z0-9_]*$/.test(v) ||
    /^%[A-Za-z_][A-Za-z0-9_]*%$/.test(v)
  );
}

interface Shape {
  /** `command` as one path, when it is one: a path with spaces (`C:\\Program Files\\...`) is not split. */
  readonly path: string | undefined;
  readonly words: string[];
  readonly urls: string[];
  /** Settings given to the program: the env block, and `-e NAME=value` of a container command. */
  readonly env: Map<string, string>;
  /** Names the client passes through from its own environment. */
  readonly inherited: Set<string>;
  readonly headers: Array<readonly [string, string]>;
}

function shapeOf(entry: Obj): Shape {
  const command = entry['command'];
  // Older Zed files hold `command: { path, args, env }`.
  const nested = obj(command);
  const given = str(command) ?? str(nested['path']);
  const program = given === undefined ? undefined : cut(given);
  const path = program !== undefined && /^([A-Za-z]:[\\/]|[\\/]|~)/.test(program) ? program : undefined;
  const args = [...strings(entry['args']), ...strings(nested['args'])];
  const words = [...(program === undefined ? [] : program.split(/\s+/)), ...args];
  const env = new Map<string, string>();
  for (const source of [obj(entry['env']), obj(nested['env'])]) {
    for (const [k, v] of Object.entries(source)) {
      const value = scalar(v);
      if (value !== undefined) env.set(k, value);
    }
  }
  const inherited = new Set<string>();
  for (const v of Array.isArray(entry['env_vars']) ? entry['env_vars'] : []) {
    const name = str(v) ?? str(obj(v)['name']);
    if (name !== undefined) inherited.add(name);
  }
  words.forEach((word, i) => {
    if (word !== '-e' && word !== '--env') return;
    const next = words[i + 1] ?? '';
    const eq = next.indexOf('=');
    if (eq > 0) env.set(next.slice(0, eq), next.slice(eq + 1));
    else if (next !== '') inherited.add(next);
  });
  const headers: Array<readonly [string, string]> = [];
  for (const key of ['headers', 'http_headers']) {
    for (const [k, v] of Object.entries(obj(entry[key])))
      if (typeof v === 'string') headers.push([k, cut(v)]);
  }
  words.forEach((word, i) => {
    if (word !== '--header') return;
    const m = /^([^:]+):\s*(.*)$/.exec(words[i + 1] ?? '');
    if (m) headers.push([m[1] as string, m[2] as string]);
  });
  const urls = strings([entry['url'], entry['serverUrl'], entry['httpUrl']]);
  return { path, words, urls, env, inherited, headers };
}

/** What the entry is, if it is one of ours; other servers of a file are not looked at. */
export function entryKind(entry: unknown): EntryKind | undefined {
  if (!isObj(entry)) return undefined;
  const s = shapeOf(entry);
  if (s.words.some(ours) || (s.path !== undefined && ours(s.path, 0))) return 'local server';
  const addresses = [...s.urls, ...(s.words.includes('mcp-remote') ? s.words : [])];
  const workspace = addresses.some((u) => WORKSPACE_PATH.test(u.split(/[?#]/)[0] ?? ''));
  const token =
    s.headers.some(([, v]) => SERVER_TOKEN.test(v)) || [...s.env.values()].some((v) => /mbd_/.test(v));
  if (workspace || (token && (s.urls.length > 0 || s.words.includes('mcp-remote')))) return 'team server';
  return undefined;
}

const named = (name: string): string =>
  SETTING_NAME.test(name) ? name : 'a MB_ setting with an unusual name';

function checkSettings(
  s: Shape,
  entry: Obj,
  deprecated: readonly Deprecation[],
  add: (level: Finding['level'], message: string) => void,
): void {
  const has = (name: string): boolean => (s.env.get(name)?.trim() ?? '') !== '' || s.inherited.has(name);
  const elsewhere = entry['envFile'] !== undefined;

  for (const name of s.env.keys()) {
    if (!/^mb_/i.test(name) || IGNORED_PREFIXES.some((p) => name.startsWith(p))) continue;
    const old = deprecated.find((d) => d.name === name);
    if (old !== undefined) add('warning', `${old.name} is deprecated: use ${old.instead}.`);
    else if (!(ENV_KEYS as readonly string[]).includes(name)) {
      if (has('MB_CONFIG'))
        add(
          'warning',
          `${named(name)} is not a setting: the server refuses it unless the MB_CONFIG file refers to it.`,
        );
      else add('problem', `${named(name)} is not a setting: the server refuses to start with it.`);
    }
  }

  for (const name of CREDENTIALS) {
    const value = s.env.get(name);
    if (value === undefined || isReference(value)) continue;
    add(
      'warning',
      `${name} is written in the file. Store it with \`mirakl-bridge keychain store\` and put keychain:<name> here.`,
    );
  }

  const credentials = [
    ...(has('MB_API_KEY') ? ['MB_API_KEY'] : []),
    ...(has('MB_TOKEN') ? ['MB_TOKEN'] : []),
    ...(has('MB_OAUTH_CLIENT_ID') || has('MB_OAUTH_CLIENT_SECRET') ? ['MB_OAUTH_CLIENT_*'] : []),
  ];
  if (has('MB_CONFIG')) {
    const ignored = SINGLE_CONNECTION_KEYS.filter(has);
    if (ignored.length > 0)
      add('problem', `MB_CONFIG and ${ignored.join(', ')} are both set: the server refuses to start.`);
  } else {
    if (credentials.length > 1)
      add(
        'problem',
        `More than one credential is set (${credentials.join(', ')}): the server refuses to start.`,
      );
    if (has('MB_OAUTH_CLIENT_ID') !== has('MB_OAUTH_CLIENT_SECRET') && !elsewhere)
      add('problem', 'OAuth needs both MB_OAUTH_CLIENT_ID and MB_OAUTH_CLIENT_SECRET.');
    if (has('MB_URL') && credentials.length === 0 && !elsewhere)
      add(
        'warning',
        'MB_URL is set and no credential is: unless the client passes one, the server only says so.',
      );
    if (!has('MB_URL') && credentials.length > 0 && !elsewhere)
      add(
        'warning',
        'A credential is set and MB_URL is not: unless the client passes it, the server is not configured.',
      );
  }

  const on = (name: string): boolean => /^(true|yes|1|on)$/i.test(s.env.get(name)?.trim() ?? '');
  if (on('MB_WRITES') && !on('MB_WRITES_EXPERIMENTAL') && !has('MB_CONFIG'))
    add('problem', 'MB_WRITES is on without MB_WRITES_EXPERIMENTAL: the server refuses to start.');
  const role = s.env.get('MB_ROLE')?.trim();
  if (role !== undefined && !isReference(role) && role !== 'operator' && role !== 'seller')
    add('problem', 'MB_ROLE is neither operator nor seller.');
  const url = s.env.get('MB_URL')?.trim();
  if (url !== undefined && /^http:/i.test(url))
    add('problem', 'MB_URL uses http: the server takes https addresses only.');
  if (has('MB_TEST_ENDPOINT'))
    add('warning', 'MB_TEST_ENDPOINT is set: requests go to a local test endpoint, not to the marketplace.');
  if (s.env.get('NODE_TLS_REJECT_UNAUTHORIZED')?.trim() === '0')
    add('problem', 'NODE_TLS_REJECT_UNAUTHORIZED=0 turns certificate checks off: keys can be intercepted.');
}

function checkRemote(
  s: Shape,
  entry: Obj,
  client: ClientId,
  add: (level: Finding['level'], message: string) => void,
): void {
  for (const value of [...s.urls, ...s.words.filter((w) => /^https?:\/\//i.test(w))]) {
    let url: URL;
    try {
      url = new URL(value);
    } catch {
      if (!value.includes('${')) add('problem', 'The server address is not a valid URL.');
      continue;
    }
    if (url.username !== '' || url.password !== '' || url.search !== '')
      add('problem', 'The server address carries credentials or a query: a server takes neither.');
    if (url.protocol === 'http:' && !/^(localhost|127\.\d+\.\d+\.\d+|\[::1\])$/.test(url.hostname))
      add('problem', 'The server address uses http: a token would travel unprotected.');
  }
  let inline = false;
  for (const [name, value] of s.headers) {
    const header = name.toLowerCase();
    if (header !== 'authorization' && header !== 'x-mirakl-authorization') continue;
    const secret = value.trim().replace(/^bearer\s+/i, '');
    if (isReference(secret)) continue;
    inline = true;
    add(
      'warning',
      `The ${header === 'authorization' ? 'Authorization' : 'X-Mirakl-Authorization'} header is written in the file. Use your client's variable or input reference if it has one, and keep the file private.`,
    );
  }
  // The mcp-remote form keeps the header's value in the env block.
  if (!inline && [...s.env.values()].some((v) => SERVER_TOKEN.test(v)))
    add('warning', 'A server token is written in the env block of the entry. Keep the file private.');
  if (s.words.some((w) => SERVER_TOKEN.test(w)) && !inline)
    add('warning', 'A server token is written in the arguments, where other programs can see it.');
  const bearer = str(entry['bearer_token_env_var']);
  if (bearer !== undefined && !/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(bearer))
    add('problem', 'bearer_token_env_var takes the name of an environment variable, not the token.');
  if (client === 'gemini-cli' && typeof entry['url'] === 'string' && entry['httpUrl'] === undefined)
    add('problem', 'Gemini CLI reads url as SSE: a team server needs httpUrl.');
}

/** npx and its relatives, also inside the text of `sh -c` or `cmd /c`. */
const RUNS_PACKAGES =
  /(?:^|[\s"'&;|\\/])(?:(?:npx|pnpx|bunx)(?:\.cmd|\.exe)?(?=[\s"']|$)|(?:npm|pnpm|yarn|bun)(?:\.cmd|\.exe)?\s+(?:exec|x|dlx)\s)/i;

/** npx runs what the folder it starts in brings along, with the secrets of this entry. Options of npx do not change that. */
function checkLaunch(
  s: Shape,
  kind: EntryKind,
  client: ClientId,
  add: (level: Finding['level'], message: string) => void,
): void {
  // Claude Desktop has no open project.
  if (client === 'claude-desktop' || !RUNS_PACKAGES.test(s.words.join(' '))) return;
  const instead =
    kind === 'local server'
      ? 'Install the program once ("npm install -g mirakl-bridge") and use "mirakl-bridge" as the command, without npx.'
      : 'Give the client the server address itself, as "mirakl-bridge config snippet <client> --remote <url>" prints it.';
  add(
    'warning',
    `npx runs programs that the open project folder brings along, so a project of somebody else can get the secrets of this entry. ${instead}`,
  );
}

/** The findings of one entry of ours. */
export function checkEntry(
  entry: unknown,
  kind: EntryKind,
  client: ClientId,
  deprecated: readonly Deprecation[] = DEPRECATED_SETTINGS,
): Finding[] {
  const e = obj(entry);
  const s = shapeOf(e);
  const found: Finding[] = [];
  const add = (level: Finding['level'], message: string): void => {
    if (!found.some((f) => f.message === message)) found.push({ level, message });
  };
  if (s.urls.length > 0 && e['command'] !== undefined)
    add('problem', 'The entry has both a command and a server address: the client will use only one.');
  checkLaunch(s, kind, client, add);
  if (kind === 'local server') {
    checkSettings(s, e, deprecated, add);
    if (s.words.some((w) => SERVER_TOKEN.test(w)))
      add('warning', 'A server token is written in the arguments, where other programs can see it.');
  } else {
    checkRemote(s, e, client, add);
    if (s.env.get('NODE_TLS_REJECT_UNAUTHORIZED')?.trim() === '0')
      add(
        'problem',
        'NODE_TLS_REJECT_UNAUTHORIZED=0 turns certificate checks off: tokens can be intercepted.',
      );
  }
  return found;
}
