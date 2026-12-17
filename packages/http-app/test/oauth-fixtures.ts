// SPDX-License-Identifier: Apache-2.0
// OAuth state made straight in the storage for the admin tests: clients, a consent and a redeemed code (a live device
// with an access token), without going through the /oauth routes.
import { hashToken } from '@mirakl-bridge/auth';
import type { OAuthClientRecord, Storage, TokenRecord } from '@mirakl-bridge/storage';

let n = 0;

export const cimdClient = (
  s: Storage,
  now: number,
  host = 'app.harbor-notes.example',
): Promise<OAuthClientRecord> =>
  s.oauth.clients.upsertCimd(
    {
      clientId: `https://${host}/client.json`,
      name: 'Harbor Notes',
      redirectUris: [`https://${host}/callback`],
      authMethod: 'none',
      fetchedAt: now,
      staleAt: now + 3_600_000,
    },
    now,
  );

export const dcrClient = (s: Storage, now: number): Promise<OAuthClientRecord> => {
  n++;
  return s.oauth.clients.registerDcr(
    {
      clientId: `dcr_harbor${n}`,
      name: 'Pier Helper',
      redirectUris: ['http://127.0.0.1:8123/cb'],
      authMethod: 'client_secret_basic',
      secretHash: 'ab'.repeat(32),
    },
    now,
    { maxClients: 100 },
  );
};

/** A live OAuth device of `userId` on `workspaceId` for `client`, with its access token hash. */
export async function oauthDevice(
  s: Storage,
  now: number,
  userId: string,
  workspaceId: string,
  client: OAuthClientRecord,
): Promise<{ device: TokenRecord; accessHash: string }> {
  n++;
  const codeHash = await hashToken(`code-${n}`);
  const { device } = await s.oauth.consent(
    {
      userId,
      workspaceId,
      clientRowId: client.id,
      deviceName: `OAuth ${n}`,
      deviceHash: await hashToken(`device-${n}`),
      deviceExpiresAt: now + 86_400_000,
      maxLiveDevices: 10,
      code: {
        hash: codeHash,
        redirectUri: client.redirectUris[0] as string,
        resource: 'https://team.example.test/w/x/mcp',
        codeChallenge: 'a'.repeat(43),
        expiresAt: now + 60_000,
      },
    },
    now,
  );
  const accessHash = await hashToken(`access-${n}`);
  const done = await s.oauth.redeemCode(
    codeHash,
    client.id,
    {
      accessHash,
      accessExpiresAt: now + 3_600_000,
      refreshHash: await hashToken(`refresh-${n}`),
      refreshExpiresAt: now + 86_400_000,
    },
    now,
  );
  if (done.outcome !== 'redeemed') throw new Error(`redeem ${done.outcome}`);
  return { device, accessHash };
}
