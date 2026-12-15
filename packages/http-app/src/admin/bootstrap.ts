// SPDX-License-Identifier: Apache-2.0
// The first owner and their first admin token (the `admin init` command calls this). Allowed only while no owner exists.
import { hashToken, newToken } from '@mirakl-bridge/auth';
import type { Random } from '@mirakl-bridge/core';
import type { Storage, TokenRecord, UserRecord } from '@mirakl-bridge/storage';
import { email, userName } from './schemas.ts';

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Creates the first owner and an admin token (30 days) and returns the token text, which is not stored and cannot be
 * shown again. Throws when an owner already exists or the input is not valid. Both writes carry an audit row
 * (`admin` / `owner.bootstrap`, then `token.create`). The two writes are separate: if the second fails the owner exists
 * without a token; make a token for them with another admin tool, or recreate the database.
 */
export async function bootstrapOwner(
  storage: Storage,
  input: { name: string; email: string },
  now: number,
  random?: Random,
): Promise<{ user: UserRecord; token: string; tokenRecord: TokenRecord }> {
  const name = userName.safeParse(input.name);
  if (!name.success)
    throw new Error('The owner name must be 1 to 200 characters without control characters.');
  const mail = email.safeParse(input.email);
  if (!mail.success) throw new Error('The owner email is not a valid email address.');
  if ((await storage.users.count('owner')) > 0)
    throw new Error(
      'An owner already exists: the server is already set up. Ask an owner for an admin token (POST /admin/api/v1/tokens).',
    );
  const user = await storage.users.create({ name: name.data, email: mail.data, role: 'owner' }, now, {
    audit: { at: now, kind: 'admin', action: 'owner.bootstrap', outcome: 'ok' },
  });
  const token = random === undefined ? newToken('admin') : newToken('admin', random);
  const tokenRecord = await storage.tokens.create(
    {
      kind: 'admin',
      userId: user.id,
      name: 'bootstrap',
      hash: await hashToken(token),
      expiresAt: now + 30 * DAY_MS,
    },
    now,
    { audit: { at: now, kind: 'admin', action: 'token.create', outcome: 'ok', userId: user.id } },
  );
  return { user, token, tokenRecord };
}
