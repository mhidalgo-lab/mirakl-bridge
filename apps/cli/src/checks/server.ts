// SPDX-License-Identifier: Apache-2.0
// `mirakl-bridge doctor --server <url>` (ADR-0034): is this team server healthy, and does this device token work?
// Requests go only to the origin the user named, through `outboundFetch` (no redirect is followed), each with a time
// limit and a size cap. Nothing the server says is printed, except numbers, fixed words and a strict version or code.
import { type FetchLike, outboundFetch, VERSION } from '@mirakl-bridge/core';
import type { Env } from '../config.ts';
import { isStrictLoopbackHost } from '../serve/env.ts';

const TIMEOUT_MS = 15_000;
const SMALL_BYTES = 64 * 1024;
const MCP_BYTES = 4 * 1024 * 1024;
const PROTOCOL = '2025-06-18';

export interface ServerAddress {
  readonly origin: string;
  /** Present when the address is a workspace endpoint. */
  readonly workspace?: string;
}

/** A server's origin or a workspace endpoint: https (http for this machine only), nothing else in it. */
export function parseServerAddress(value: string): ServerAddress | undefined {
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    return undefined;
  }
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isStrictLoopbackHost(url.hostname)))
    return undefined;
  if (url.username !== '' || url.password !== '' || url.search !== '' || url.hash !== '') return undefined;
  if (url.pathname === '/') return { origin: url.origin };
  const workspace = /^\/w\/([a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?)\/mcp\/?$/.exec(url.pathname)?.[1];
  return workspace === undefined ? undefined : { origin: url.origin, workspace };
}

interface Reply {
  readonly status: number;
  readonly headers: Headers;
  readonly text: string;
}

class RequestFailure extends Error {}

/** A failure in our words; of the underlying error only an upper-case code is kept. */
function failureOf(error: unknown): RequestFailure {
  if (error instanceof RequestFailure) return error;
  const name = (error as { name?: unknown })?.name;
  if (name === 'TimeoutError' || name === 'AbortError') return new RequestFailure('timed out');
  const code = (error as { cause?: { code?: unknown } })?.cause?.code;
  return new RequestFailure(
    typeof code === 'string' && /^[A-Z][A-Z0-9_]{1,63}$/.test(code) ? code : 'connection failed',
  );
}

async function request(fetchLike: FetchLike, url: string, init: RequestInit, max: number): Promise<Reply> {
  try {
    const res = await fetchLike(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
    const chunks: Uint8Array[] = [];
    let length = 0;
    const reader = res.body?.getReader();
    while (reader !== undefined) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > max) {
        await reader.cancel();
        throw new RequestFailure('the answer is too large');
      }
      chunks.push(value);
    }
    return { status: res.status, headers: res.headers, text: Buffer.concat(chunks).toString('utf8') };
  } catch (error) {
    throw failureOf(error);
  }
}

const redirected = (status: number): boolean => status >= 300 && status < 400;

function parsed(text: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(text);
    return value !== null && typeof value === 'object' ? (value as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

/** The JSON-RPC response of a reply, sent as JSON or as server-sent events. */
function rpcResult(reply: Reply, id: number): Record<string, unknown> | undefined {
  const messages = (reply.headers.get('content-type') ?? '').includes('text/event-stream')
    ? reply.text.split(/\r?\n\r?\n/).map((event) =>
        event
          .split(/\r?\n/)
          .filter((l) => l.startsWith('data:'))
          .map((l) => l.slice(5).trim())
          .join('\n'),
      )
    : [reply.text];
  for (const message of messages) {
    const value = parsed(message);
    const result = value?.['result'];
    if (value?.['id'] === id && result !== null && typeof result === 'object')
      return result as Record<string, unknown>;
  }
  return undefined;
}

async function metadata(
  fetchLike: FetchLike,
  address: ServerAddress,
  out: (line: string) => void,
): Promise<boolean> {
  const { origin, workspace } = address;
  const get = async (path: string) =>
    request(fetchLike, `${origin}${path}`, { headers: { accept: 'application/json' } }, SMALL_BYTES);
  const server = await get('/.well-known/oauth-authorization-server');
  if (server.status === 404) {
    out('OAuth metadata: not served (OAuth is off; clients use device tokens)');
    return true;
  }
  /** Too busy or broken just now: that says nothing about the addresses in the documents. */
  const unread = (status: number): boolean => {
    if (status !== 429 && status < 500) return false;
    out(`OAuth metadata: could not be read (HTTP ${status}); try again later`);
    return true;
  };
  if (unread(server.status)) return false;
  const doc = server.status === 200 ? parsed(server.text) : undefined;
  const ours = (v: unknown): boolean => typeof v === 'string' && v.startsWith(`${origin}/`);
  let consistent =
    doc?.['issuer'] === origin && ours(doc['authorization_endpoint']) && ours(doc['token_endpoint']);
  if (consistent && workspace !== undefined) {
    const resource = await get(`/.well-known/oauth-protected-resource/w/${workspace}/mcp`);
    if (unread(resource.status)) return false;
    consistent =
      resource.status === 200 && parsed(resource.text)?.['resource'] === `${origin}/w/${workspace}/mcp`;
  }
  out(
    consistent
      ? 'OAuth metadata: served'
      : 'OAuth metadata: does not match this address (check MB_PUBLIC_URL of the server and any proxy)',
  );
  return consistent;
}

async function authenticate(
  fetchLike: FetchLike,
  address: ServerAddress,
  token: string,
  out: (line: string) => void,
): Promise<boolean> {
  const url = `${address.origin}/w/${address.workspace}/mcp`;
  let session: string | undefined;
  const call = async (
    id: number,
    method: string,
    params: unknown,
  ): Promise<Record<string, unknown> | string> => {
    const reply = await request(
      fetchLike,
      url,
      {
        method: 'POST',
        headers: {
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          'mcp-protocol-version': PROTOCOL,
          ...(session === undefined ? {} : { 'mcp-session-id': session }),
        },
        body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
      },
      MCP_BYTES,
    );
    if (redirected(reply.status)) return 'the server answered with a redirect, which is not followed';
    if (reply.status !== 200) {
      const code = (parsed(reply.text)?.['error'] as { code?: unknown } | undefined)?.code;
      const known = typeof code === 'string' && /^MB_[A-Z_]{1,40}$/.test(code) ? `, ${code}` : '';
      return `HTTP ${reply.status}${known}`;
    }
    const given = reply.headers.get('mcp-session-id');
    if (given !== null && /^[A-Za-z0-9._-]{1,128}$/.test(given)) session = given;
    return rpcResult(reply, id) ?? 'the answer is not an MCP response';
  };

  const hello = await call(1, 'initialize', {
    protocolVersion: PROTOCOL,
    capabilities: {},
    clientInfo: { name: 'mirakl-bridge-doctor', version: VERSION },
  });
  if (typeof hello === 'string') {
    out(`Authentication: failed (${hello})`);
    if (hello.startsWith('HTTP 401'))
      out(
        'The token may be expired or revoked, or its user has no grant on this workspace. A workspace in pass-through mode also needs your own Mirakl key, which doctor does not send.',
      );
    return false;
  }
  out(`Authentication: ok (workspace ${address.workspace})`);
  const version = (hello['serverInfo'] as { version?: unknown } | undefined)?.version;
  if (typeof version === 'string' && /^\d{1,4}\.\d{1,4}\.\d{1,4}(-[0-9A-Za-z.]{1,20})?$/.test(version))
    out(`Server version: ${version}`);
  const list = await call(2, 'tools/list', {});
  const tools = typeof list === 'string' ? undefined : list['tools'];
  if (!Array.isArray(tools)) {
    out(`Tools: could not be listed (${typeof list === 'string' ? list : 'no list in the answer'})`);
    return false;
  }
  out(`Tools: ${tools.length}`);
  return true;
}

/** Exit code: 0 when everything that could be checked is right. */
export async function checkServer(
  address: ServerAddress,
  token: string | undefined,
  env: Env,
  out: (line: string) => void,
  fetchLike: FetchLike = outboundFetch,
): Promise<number> {
  const secure = address.origin.startsWith('https:');
  const unverified = env['NODE_TLS_REJECT_UNAUTHORIZED'] === '0';
  out(
    `Server: ${address.origin}${address.workspace === undefined ? '' : ` (workspace ${address.workspace})`}`,
  );
  let health: Reply;
  try {
    health = await request(fetchLike, `${address.origin}/healthz`, {}, SMALL_BYTES);
  } catch (error) {
    out(`Health: failed (${failureOf(error).message})`);
    return 1;
  }
  out(
    !secure
      ? 'TLS: not used (http to this machine)'
      : unverified
        ? 'TLS: NOT verified (NODE_TLS_REJECT_UNAUTHORIZED=0 turns certificate checks off)'
        : 'TLS: certificate verified',
  );
  if (redirected(health.status)) {
    out('Health: failed (redirect, not followed; use the exact address of the server)');
    return 1;
  }
  const healthy = health.status === 200 && health.text.trim() === 'ok';
  out(healthy ? 'Health: ok' : `Health: failed (HTTP ${health.status}; is this a mirakl-bridge server?)`);
  if (!healthy) return 1;
  try {
    let good = await metadata(fetchLike, address, out);
    if (token === undefined) {
      out('Authentication: not checked (give a device token with --secret-env NAME or --secret-stdin)');
    } else if (secure && unverified) {
      out('Authentication: not checked (the token is not sent without certificate checks)');
      good = false;
    } else {
      good = (await authenticate(fetchLike, address, token, out)) && good;
    }
    return good && !(secure && unverified) ? 0 : 1;
  } catch (error) {
    out(`Check stopped: ${failureOf(error).message}`);
    return 1;
  }
}
