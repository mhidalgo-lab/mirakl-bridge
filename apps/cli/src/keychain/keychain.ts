// SPDX-License-Identifier: Apache-2.0
// Stored keys (ADR-0027). An item is a secret together with where it may be sent: the instance, its kind and, for an
// OAuth client secret, the token URL. It is released only to a configuration that names exactly those, so editing a
// configuration file cannot send a stored key to another server.
import { apiBaseProblems, normaliseApiBase, Secret, tokenUrlProblems } from '@mirakl-bridge/core';
import { type Backend, type BackendOptions, backendFor } from './backends.ts';
import { KeychainError } from './errors.ts';
import { spawnRunner } from './runner.ts';

export { KeychainError } from './errors.ts';

export const KINDS = ['api-key', 'token', 'oauth-client-secret'] as const;
export type SecretKind = (typeof KINDS)[number];

/** A setting with this prefix names a stored item instead of holding the secret. */
export const REFERENCE_PREFIX = 'keychain:';

const ITEM_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
/** Windows Credential Manager holds 2560 bytes; the same limit on every system. */
export const MAX_ITEM_BYTES = 2560;

export interface Binding {
  readonly kind: SecretKind;
  /** The normalised API base. */
  readonly instance: string;
  /** Present for `oauth-client-secret` only. */
  readonly tokenUrl?: string;
}

export interface StoredKey extends Binding {
  readonly secret: Secret;
}

export function itemName(name: string): string {
  if (!ITEM_NAME.test(name))
    throw new KeychainError(
      'A stored key has a name of 1 to 64 letters, digits, ".", "_" or "-", starting with a letter or digit.',
    );
  return name;
}

/** The binding as it is stored and compared; refuses addresses a connection could not use. */
export function bindingFor(kind: SecretKind, url: string, tokenUrl?: string): Binding {
  const instance = normaliseApiBase(url);
  const problems = apiBaseProblems(instance);
  if (kind === 'oauth-client-secret') {
    if (tokenUrl === undefined) problems.push('an OAuth client secret needs a token URL');
    else problems.push(...tokenUrlProblems(tokenUrl));
  }
  if (problems.length > 0) throw new KeychainError(`${problems.join('; ')}.`);
  return kind === 'oauth-client-secret'
    ? { kind, instance, tokenUrl: new URL(tokenUrl as string).href }
    : { kind, instance };
}

function encode(binding: Binding, secret: string): string {
  return Buffer.from(JSON.stringify({ v: 1, ...binding, secret }), 'utf8').toString('base64url');
}

function decode(name: string, value: string): StoredKey {
  const damaged = new KeychainError(
    `The keychain item "${name}" is not a key stored by mirakl-bridge, or it is damaged. Store it again with \`mirakl-bridge keychain store\`.`,
  );
  let item: Record<string, unknown>;
  try {
    item = JSON.parse(Buffer.from(value.trim(), 'base64url').toString('utf8')) as Record<string, unknown>;
  } catch {
    // The parse error would quote the content: it is dropped.
    throw damaged;
  }
  const { v, kind, instance, tokenUrl, secret } = item ?? {};
  if (
    v !== 1 ||
    !(KINDS as readonly unknown[]).includes(kind) ||
    typeof instance !== 'string' ||
    typeof secret !== 'string' ||
    secret === '' ||
    (kind === 'oauth-client-secret') !== (typeof tokenUrl === 'string')
  )
    throw damaged;
  return {
    kind: kind as SecretKind,
    instance,
    ...(typeof tokenUrl === 'string' ? { tokenUrl } : {}),
    secret: new Secret(secret),
  };
}

export type KeychainOptions = Partial<BackendOptions>;

export class Keychain {
  readonly #options: KeychainOptions;
  #backend: Backend | undefined;

  constructor(options: KeychainOptions = {}) {
    this.#options = options;
  }

  /** Made on first use, so a configuration without references never looks for a keychain. */
  #store(): Backend {
    this.#backend ??= backendFor({
      platform: process.platform,
      env: process.env,
      run: spawnRunner,
      uid: process.getuid?.(),
      ...this.#options,
    });
    return this.#backend;
  }

  get label(): string {
    return this.#store().label;
  }

  read(name: string): StoredKey | undefined {
    const value = this.#store().get(itemName(name));
    return value === undefined ? undefined : decode(name, value);
  }

  write(name: string, binding: Binding, secret: string): void {
    itemName(name);
    if (secret === '' || /[\s\p{Cc}]/u.test(secret))
      throw new KeychainError('The secret is empty or contains spaces or control characters.');
    const value = encode(binding, secret);
    if (value.length > MAX_ITEM_BYTES)
      throw new KeychainError('The secret is too long to be stored in the keychain.');
    const store = this.#store();
    store.set(name, value);
    // Read back: not every tool reports a failed write.
    if (store.get(name)?.trim() !== value)
      throw new KeychainError(
        `The ${store.label} did not keep the item. It may be locked, or access may have been denied.`,
      );
  }

  delete(name: string): boolean {
    return this.#store().remove(itemName(name));
  }

  /** The secret of `name`, only for the place it was stored for. */
  release(name: string, expected: Binding): Secret {
    const item = this.read(name);
    if (item === undefined)
      throw new KeychainError(
        `There is no key "${name}" in the ${this.label}. Store it with \`mirakl-bridge keychain store ${name} --url <instance>\`.`,
      );
    const differs =
      item.instance !== expected.instance
        ? 'instance'
        : item.kind !== expected.kind
          ? 'kind of credential'
          : item.tokenUrl !== expected.tokenUrl
            ? 'OAuth token URL'
            : undefined;
    if (differs !== undefined)
      throw new KeychainError(
        `The key "${name}" was stored for another ${differs}, so it is not used. Run \`mirakl-bridge keychain check ${name}\` to see what it was stored for, and store it again if the change is intended.`,
      );
    return item.secret;
  }
}
