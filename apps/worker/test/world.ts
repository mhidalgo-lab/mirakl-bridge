// SPDX-License-Identifier: Apache-2.0
// A seeded team server on the test D1 database, under the Worker's own master key: one operator workspace on the
// invented marketplace of the core harness, one member with a device token.

import { env } from 'cloudflare:workers';
import { credentialAad, hashToken, loadKeyring, newToken, seal } from '@mirakl-bridge/auth';
import { newId, type Storage } from '@mirakl-bridge/storage';
import { openD1Storage } from '@mirakl-bridge/storage-d1';
import { FAKE_OPERATOR_KEY } from '../../../packages/core/test/harness/index.ts';
import { emptyD1 } from './d1-shim.ts';

export const PUBLIC_URL = 'https://mcp.example.test';
export const ALL_GROUPS = [
  'core',
  'orders',
  'offers',
  'shops',
  'catalog',
  'imports',
  'diagnostics',
  'messages',
  'reports',
];

export interface SeededWorld {
  readonly storage: Storage;
  readonly token: string;
  readonly slug: string;
  readonly userId: string;
  readonly workspaceId: string;
}

export async function seedWorld(now = Date.now()): Promise<SeededWorld> {
  const db = await emptyD1();
  const storage = openD1Storage(db);
  await storage.migrate();
  const keyring = await loadKeyring({ current: (env as unknown as { MB_MASTER_KEY: string }).MB_MASTER_KEY });
  const instance = await storage.instances.create(
    { name: 'harbor', apiBase: 'https://harbor-lane.mirakl.net/api' },
    now,
  );
  const credentialId = newId('crd');
  await storage.credentials.create(
    {
      id: credentialId,
      instanceId: instance.id,
      name: 'ops',
      role: 'operator',
      authKind: 'bearer',
      sealed: await seal(
        keyring,
        FAKE_OPERATOR_KEY,
        credentialAad({ id: credentialId, instanceId: instance.id, role: 'operator' }),
      ),
      hint: '…',
    },
    now,
  );
  const slug = 'harbor-lane';
  const workspace = await storage.workspaces.create(
    {
      slug,
      name: slug,
      mode: 'stored',
      instanceId: instance.id,
      credentialId,
      role: 'operator',
      groups: ALL_GROUPS,
      customerData: false,
      accounting: false,
    },
    now,
  );
  const user = await storage.users.create({ name: 'Dana', email: 'dana@example.test', role: 'member' }, now);
  await storage.grants.create(
    {
      workspaceId: workspace.id,
      userId: user.id,
      groups: ALL_GROUPS,
      customerData: false,
      accounting: false,
    },
    now,
  );
  const token = newToken('device');
  await storage.tokens.create(
    {
      kind: 'device',
      userId: user.id,
      workspaceId: workspace.id,
      name: 'laptop',
      hash: await hashToken(token),
      expiresAt: now + 86_400_000,
    },
    now,
  );
  return { storage, token, slug, userId: user.id, workspaceId: workspace.id };
}

export function mcpRequest(world: SeededWorld, body: unknown, id = 1): Request {
  return new Request(`${PUBLIC_URL}/w/${world.slug}/mcp`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${world.token}`,
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      'cf-connecting-ip': '203.0.113.7',
    },
    body: JSON.stringify({ jsonrpc: '2.0', id, ...(body as object) }),
  });
}

/** The JSON-RPC message of a response (JSON or a one-event SSE stream). */
export async function rpcResult(res: Response): Promise<{ result?: unknown; error?: unknown }> {
  const text = await res.text();
  const data = text.startsWith('{') ? text : (/^data: (.*)$/m.exec(text)?.[1] ?? '{}');
  return JSON.parse(data) as { result?: unknown; error?: unknown };
}

/** Another member of the seeded workspace with `devices` device tokens. */
export async function addMember(
  world: SeededWorld,
  name: string,
  devices = 1,
  now = Date.now(),
): Promise<{ userId: string; tokens: string[] }> {
  const user = await world.storage.users.create(
    { name, email: `${name.toLowerCase()}@example.test`, role: 'member' },
    now,
  );
  await world.storage.grants.create(
    {
      workspaceId: world.workspaceId,
      userId: user.id,
      groups: ALL_GROUPS,
      customerData: false,
      accounting: false,
    },
    now,
  );
  const tokens: string[] = [];
  for (let i = 0; i < devices; i++) {
    const token = newToken('device');
    await world.storage.tokens.create(
      {
        kind: 'device',
        userId: user.id,
        workspaceId: world.workspaceId,
        name: `device-${i}`,
        hash: await hashToken(token),
        expiresAt: now + 86_400_000,
      },
      now,
    );
    tokens.push(token);
  }
  return { userId: user.id, tokens };
}

/** An MCP request for a given token. */
export function mcpRequestFor(world: SeededWorld, token: string, body: unknown, id = 1): Request {
  return new Request(`${PUBLIC_URL}/w/${world.slug}/mcp`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      'cf-connecting-ip': '203.0.113.7',
    },
    body: JSON.stringify({ jsonrpc: '2.0', id, ...(body as object) }),
  });
}
