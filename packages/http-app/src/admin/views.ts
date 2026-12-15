// SPDX-License-Identifier: Apache-2.0
// What the API shows of a record. Credentials never show `sealed`; tokens never show their hash.
import type { CredentialRecord, TokenRecord } from '@mirakl-bridge/storage';

export function credentialView(c: CredentialRecord): Omit<CredentialRecord, 'sealed'> {
  const { sealed: _sealed, ...rest } = c;
  return rest;
}

export function tokenView(t: TokenRecord): Omit<TokenRecord, 'hash'> {
  const { hash: _hash, ...rest } = t;
  return rest;
}
