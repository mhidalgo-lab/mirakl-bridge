// SPDX-License-Identifier: Apache-2.0
// /instances. Owner-only to create or delete; the URL policy of the server runs on create (P2-15). The operations are
// shared with the panel (ADR-0022): one role check, one validation and one audit row whoever asks.
import {
  normaliseApiBase,
  serverInstanceProblems,
  serverTokenUrlProblems,
  tokenUrlForEnvironment,
} from '@mirakl-bridge/core';
import type { InstanceRecord } from '@mirakl-bridge/storage';
import type { z } from 'zod';
import type { AppDeps } from '../deps.ts';
import { listBody, pageRequest, type Router } from './api.ts';
import { ApiError, invalid, notFound } from './errors.ts';
import type { OpContext } from './ops.ts';
import { InstanceCreate, PageQuery } from './schemas.ts';

/**
 * The server's URL policy for a new instance address, including what a custom domain resolves to. Returns the
 * normalised address; refuses with an `ApiError` that never echoes it.
 */
export async function checkInstanceAddress(deps: AppDeps, typedBase: string): Promise<string> {
  const { config, resolvesToPrivate } = deps;
  // Normalising rebuilds the URL from scheme, host and path, which would silently drop credentials, a query or a
  // fragment: refuse them as typed instead.
  try {
    const typed = new URL(typedBase);
    if (typed.username !== '' || typed.password !== '' || typed.search !== '' || typed.hash !== '')
      throw invalid('apiBase', 'the instance URL must not contain credentials, a query or a fragment');
  } catch (e) {
    if (e instanceof ApiError) throw e;
  }
  const apiBase = normaliseApiBase(typedBase);
  const problems = serverInstanceProblems(apiBase, {
    allowedDomains: config.allowedInstanceDomains,
    allowPrivateAddresses: config.allowPrivateAddresses,
    testMode: config.testMode,
  });
  if (problems.length > 0)
    throw invalid(
      'apiBase',
      problems.join('; '),
      'Instance addresses are limited by the server policy (MB_ALLOWED_INSTANCE_DOMAINS, MB_ALLOW_PRIVATE_ADDRESSES).',
    );

  // Custom domains are names: what they resolve to is the host's to say (core has no DNS).
  if (resolvesToPrivate !== undefined && !config.allowPrivateAddresses) {
    const host = new URL(apiBase).hostname;
    const literal = /^[\d.]+$/.test(host) || host.startsWith('[');
    const loopback = config.testMode && (host === 'localhost' || host.endsWith('.localhost') || literal);
    if (!literal && !loopback) {
      let privateAddress: boolean;
      try {
        privateAddress = await resolvesToPrivate(host);
      } catch {
        throw invalid('apiBase', 'the instance host could not be resolved', 'Check the host name and DNS.');
      }
      if (privateAddress)
        throw invalid(
          'apiBase',
          'the instance host resolves to a private address',
          'Private addresses are refused unless the server sets MB_ALLOW_PRIVATE_ADDRESSES=true.',
        );
    }
  }
  return apiBase;
}

/** Creates an instance (owner only). The server's URL policy applies to the address. */
export async function createInstance(
  q: OpContext,
  body: z.output<typeof InstanceCreate>,
): Promise<InstanceRecord> {
  const { storage } = q.deps;
  q.requireOwner('create instances');
  const apiBase = await checkInstanceAddress(q.deps, body.apiBase);

  if (body.environment !== undefined && body.tokenUrl !== undefined)
    throw invalid('tokenUrl', 'send either environment or tokenUrl, not both');
  let tokenUrl: string | undefined;
  if (body.environment !== undefined) tokenUrl = tokenUrlForEnvironment(body.environment);
  else if (body.tokenUrl !== undefined) {
    const tokenProblems = serverTokenUrlProblems(body.tokenUrl);
    if (tokenProblems.length > 0) throw invalid('tokenUrl', tokenProblems.join('; '));
    tokenUrl = body.tokenUrl;
  }

  return storage.instances.create(
    { name: body.name, apiBase, ...(tokenUrl === undefined ? {} : { tokenUrl }) },
    q.now,
    { audit: q.audit() },
  );
}

/** Deletes an instance (owner only); storage refuses while a credential or workspace uses it. */
export async function deleteInstance(q: OpContext, id: string): Promise<void> {
  const { storage } = q.deps;
  q.requireOwner('delete instances');
  if ((await storage.instances.get(id)) === undefined) throw notFound('instance');
  await storage.instances.delete(id, { audit: q.audit({ targetId: id }) });
}

export function instanceRoutes(r: Router): void {
  const { storage } = r.deps;

  r.route('GET', '/instances', {}, async (q) => {
    const page = await storage.instances.list(pageRequest(q.query(PageQuery)));
    return { body: listBody(page) };
  });

  r.route('GET', '/instances/:id', {}, async (q) => {
    const instance = await storage.instances.get(q.id('instance'));
    if (instance === undefined) throw notFound('instance');
    return { body: instance };
  });

  r.route('POST', '/instances', { action: 'instance.create', ownerOnly: true }, async (q) => {
    const body = await q.body(InstanceCreate);
    return { status: 201, body: await createInstance(q, body) };
  });

  r.route('DELETE', '/instances/:id', { action: 'instance.delete', ownerOnly: true }, async (q) => {
    await deleteInstance(q, q.id('instance'));
    return {};
  });
}
