// SPDX-License-Identifier: Apache-2.0
// The associated data a credential's secret is sealed with (P2-03, audit #8): its id, the instance it belongs to and
// its role. Moving the row to another instance or role (a database writer repointing it) makes the secret fail to
// open instead of being sent to a host the admin never chose.
import type { CredentialRecord } from '@mirakl-bridge/storage';

export function credentialAad(record: Pick<CredentialRecord, 'id' | 'instanceId' | 'role'>): string {
  return `${record.id}|${record.instanceId}|${record.role}`;
}
