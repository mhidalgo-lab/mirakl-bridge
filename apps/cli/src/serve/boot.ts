// SPDX-License-Identifier: Apache-2.0
// Opens everything a team-server process needs and fails closed with a message that names settings, never values:
// the master key, the database, and (for `serve`) the stored secrets and instances under this server's policy.
import { credentialAad, KeyError, type Keyring, loadKeyring, unseal } from '@mirakl-bridge/auth';
import {
  createLogger,
  isPrivateAddress,
  type Logger,
  systemClock,
  webCryptoRandom,
} from '@mirakl-bridge/core';
import { type AppDeps, auditLogLine, checkInstances } from '@mirakl-bridge/http-app';
import type { Storage } from '@mirakl-bridge/storage';
import { looseFileModes, openSqliteStorage } from '@mirakl-bridge/storage-sqlite';
import { ConfigError } from '../config.ts';
import { clientAddress, proxyReportsHttp } from './client-address.ts';
import { dnsCheckedFetch, resolveAll } from './dns-fetch.ts';
import { isLoopbackHost, type ServeConfig } from './env.ts';

export interface Runtime {
  readonly deps: AppDeps;
  readonly storage: Storage;
  readonly keyring: Keyring;
  close(): Promise<void>;
}

export interface OpenOptions {
  /** Check that every stored secret opens with the configured keys, and that every instance passes the policy. */
  readonly verify: boolean;
  readonly logger?: Logger;
  /** Test hook: DNS. */
  readonly resolve?: (hostname: string) => Promise<string[]>;
}

/** The hint of a key problem is ours (it names variables); the message never holds key material. */
export function keyProblem(error: KeyError): ConfigError {
  return new ConfigError(`${error.message} ${error.hint}`);
}

export async function loadKeys(config: ServeConfig): Promise<Keyring> {
  try {
    return await loadKeyring({
      ...(config.masterKey === undefined ? {} : { current: config.masterKey }),
      ...(config.masterKeyPrevious === undefined ? {} : { previous: config.masterKeyPrevious }),
    });
  } catch (error) {
    if (error instanceof KeyError) throw keyProblem(error);
    throw error;
  }
}

/** Test mode against a loopback host or an overridden endpoint: nothing leaves the machine. */
function staysLocal(config: ServeConfig, host: string): boolean {
  return config.app.testMode && (config.endpointOverride !== undefined || isLoopbackHost(host));
}

/** Whether any address of the host is private. Literal addresses are judged without DNS. */
export function privateAddressCheck(
  config: ServeConfig,
  resolve: (hostname: string) => Promise<string[]> = resolveAll,
): (hostname: string) => Promise<boolean> {
  return async (hostname) => {
    const host = hostname.replace(/^\[|\]$/g, '');
    if (staysLocal(config, host)) return false;
    if (isPrivateAddress(host)) return true;
    if (/^[\d.]+$/.test(host) || host.includes(':')) return false; // a public literal: refused by the policy itself
    return (await resolve(host)).some((address) => isPrivateAddress(address));
  };
}

/** Every stored secret must open with the keys given: a wrong key is found at boot, not at the first tool call. */
async function verifySecrets(storage: Storage, keyring: Keyring): Promise<void> {
  let after: string | undefined;
  for (;;) {
    const page = await storage.credentials.list({ limit: 100, ...(after === undefined ? {} : { after }) });
    for (const credential of page.items) {
      try {
        await unseal(keyring, credential.sealed, credentialAad(credential));
      } catch (error) {
        if (error instanceof KeyError)
          throw new ConfigError(
            `The stored secret of credential "${credential.name}" cannot be opened: ${error.message} ${error.hint}`,
          );
        throw new ConfigError(
          `The stored secret of credential "${credential.name}" cannot be opened with the configured master key. Check MB_MASTER_KEY (and MB_MASTER_KEY_PREVIOUS while a rotation is unfinished).`,
        );
      }
    }
    if (page.next === undefined) return;
    after = page.next;
  }
}

export async function openRuntime(config: ServeConfig, options: OpenOptions): Promise<Runtime> {
  const keyring = await loadKeys(config);
  let storage: Storage;
  try {
    // Its own logger: the copy does not depend on MB_LOG_LEVEL (the admin commands run at `warn`).
    storage = openSqliteStorage(
      config.database,
      config.auditLog ? { onAudit: auditLogLine(createLogger({ level: 'info' })) } : {},
    );
  } catch {
    throw new ConfigError(
      'MB_DATABASE cannot be opened. Check that the path is correct, that its directory exists and that this user may read and write the file.',
    );
  }
  const close = (): Promise<void> => storage.close();
  try {
    try {
      await storage.migrate();
    } catch {
      throw new ConfigError(
        'The database could not be opened or migrated. Check that MB_DATABASE is a SQLite file of this server, written by this version or an older one.',
      );
    }
    const logger = options.logger ?? createLogger({ level: config.logLevel });
    const loose = looseFileModes(config.database);
    if (loose.length > 0)
      logger.warn('database files are open to other users of this host', {
        files: loose.map((f) => `${f.file} (${f.mode})`),
        hint: 'They hold sealed secrets and personal data: chmod 600 them, unless a group needs them on purpose.',
      });
    const deps: AppDeps = {
      storage,
      keyring,
      config: config.app,
      fetch: dnsCheckedFetch({
        allowPrivateAddresses: config.app.allowPrivateAddresses,
        skip: (host) => staysLocal(config, host),
        logger,
        ...(options.resolve === undefined ? {} : { resolve: options.resolve }),
      }),
      // Identity providers are reached through the identity fetch (https, enabled hosts, no redirects); the DNS check
      // of private addresses is its `resolvesToPrivate` hook below.
      identityFetch: (url, init) => fetch(url, init),
      clock: systemClock,
      random: webCryptoRandom,
      logger,
      ...(config.endpointOverride === undefined ? {} : { endpointOverride: config.endpointOverride }),
      ...(config.app.allowPrivateAddresses
        ? {}
        : { resolvesToPrivate: privateAddressCheck(config, options.resolve) }),
      // The socket's address; X-Forwarded-For only from a configured reverse proxy (MB_TRUSTED_PROXIES).
      clientAddress: (request, env) =>
        clientAddress(
          (env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined)?.incoming?.socket
            ?.remoteAddress,
          request.headers.get('x-forwarded-for'),
          config.trustedProxies,
        ),
      // Plain http as a trusted proxy reports it (ADR-0038); anybody else's header says nothing.
      reportsPlainHttp: (request, env) =>
        proxyReportsHttp(
          (env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined)?.incoming?.socket
            ?.remoteAddress,
          request.headers.get('x-forwarded-proto'),
          config.trustedProxies,
        ),
    };
    if (options.verify) {
      await verifySecrets(storage, keyring);
      const problems = await checkInstances(deps);
      if (problems.length > 0)
        throw new ConfigError(
          `Refusing to start: ${problems.length} stored instance(s) break this server's URL policy:\n${problems.map((p) => `  - ${p}`).join('\n')}\nFix the settings (MB_ALLOWED_INSTANCE_DOMAINS, MB_ALLOW_PRIVATE_ADDRESSES, MB_TEST_MODE) or remove the instance with \`mirakl-bridge admin instance remove\`.`,
        );
    }
    return { deps, storage, keyring, close };
  } catch (error) {
    await close().catch(() => undefined);
    throw error;
  }
}

/** Admin commands log warnings and errors only, unless MB_LOG_LEVEL asks for more: stdout/stderr are for results. */
export function adminLogger(config: ServeConfig, env: Readonly<Record<string, string | undefined>>): Logger {
  const asked = env['MB_LOG_LEVEL'] !== undefined && env['MB_LOG_LEVEL'].trim() !== '';
  return createLogger({ level: asked ? config.logLevel : 'warn' });
}
