// SPDX-License-Identifier: Apache-2.0

/**
 * A keychain problem, in our own words. Messages never carry a secret or anything a keychain tool printed: the tools'
 * output is only classified, never passed on.
 */
export class KeychainError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'KeychainError';
  }
}
