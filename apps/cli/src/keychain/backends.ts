// SPDX-License-Identifier: Apache-2.0
// One backend per operating system, each using the system's own tool (ADR-0027). A secret goes to a tool on standard
// input only. Item names are checked by the caller (ITEM_NAME) and values are base64url, so neither needs quoting.
import { existsSync } from 'node:fs';
import { KeychainError } from './errors.ts';
import type { CommandResult, CommandRunner } from './runner.ts';
import { WINDOWS_SCRIPT } from './windows-script.ts';

export const SERVICE = 'mirakl-bridge';

export interface Backend {
  /** What the person calls this store. */
  readonly label: string;
  /** undefined: no such item. */
  get(name: string): string | undefined;
  set(name: string, value: string): void;
  /** false: no such item. */
  remove(name: string): boolean;
}

export interface BackendOptions {
  readonly platform: NodeJS.Platform;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly run: CommandRunner;
  readonly exists?: (path: string) => boolean;
  readonly uid?: number | undefined;
}

/** Only what a tool needs to find the user's session: never the MB_* settings or anything else of ours. */
function childEnv(env: BackendOptions['env'], names: readonly string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const name of names) {
    const value = env[name];
    if (value !== undefined && value !== '') out[name] = value;
  }
  return out;
}

/** Failures that mean the same on every system. */
function ran(result: CommandResult, tool: string, missing: string): CommandResult {
  if (result.failure === 'missing') throw new KeychainError(missing);
  if (result.failure === 'timeout')
    throw new KeychainError(
      `${tool} did not answer in time. An unlock or permission prompt may be waiting on the desktop, or there is no desktop to show it on.`,
    );
  if (result.failure !== undefined || result.status === null)
    throw new KeychainError(`${tool} could not be run to the end.`);
  return result;
}

// ---- macOS -----------------------------------------------------------------------------------------------------------

const SECURITY = '/usr/bin/security';

function macos(options: BackendOptions): Backend {
  const env = childEnv(options.env, ['HOME', 'USER', 'LOGNAME']);
  const security = (args: readonly string[], input = ''): CommandResult =>
    ran(
      options.run({ file: SECURITY, args, input, env, cwd: '/' }),
      'The macOS security tool',
      `${SECURITY} is missing: the macOS Keychain cannot be used.`,
    );
  const item = (name: string): string[] => ['-s', SERVICE, '-a', name];
  const failed = (status: number | null): KeychainError => {
    // The tool exits with the low byte of the Security framework's status.
    if (status === 36)
      return new KeychainError(
        'The macOS keychain is locked and cannot ask you to unlock it (for example over SSH). Run `security unlock-keychain` in this session first.',
      );
    if (status === 128 || status === 51)
      return new KeychainError('Access to the macOS keychain item was denied or the prompt was cancelled.');
    return new KeychainError(`The macOS security tool failed (exit ${status}).`);
  };
  /** 44: errSecItemNotFound. */
  const NOT_FOUND = 44;
  return {
    label: 'macOS Keychain',
    get(name) {
      const r = security(['find-generic-password', ...item(name), '-w']);
      if (r.status === 0) return r.stdout.replace(/\r?\n$/, '');
      if (r.status === NOT_FOUND) return undefined;
      throw failed(r.status);
    },
    set(name, value) {
      // `-w <secret>` on the command line would show in the process list; `-i` reads the command from stdin.
      const r = security(['-i'], `add-generic-password -U -s ${SERVICE} -a ${name} -w ${value}\n`);
      if (r.status !== 0) throw failed(r.status);
    },
    remove(name) {
      const r = security(['delete-generic-password', ...item(name)]);
      if (r.status === 0) return true;
      if (r.status === NOT_FOUND) return false;
      throw failed(r.status);
    },
  };
}

// ---- Linux (Secret Service) ------------------------------------------------------------------------------------------

export const SECRET_TOOL_PATHS = [
  '/usr/bin/secret-tool',
  '/bin/secret-tool',
  '/usr/local/bin/secret-tool',
  '/run/current-system/sw/bin/secret-tool',
];

const NO_SECRET_SERVICE =
  'No Secret Service can be reached. It needs a D-Bus session and a keyring such as GNOME Keyring or KWallet; headless servers, containers and WSL usually have neither. Use an environment variable there.';

const LOCKED = 'The keyring is locked. Unlock it (log in to the desktop) and try again.';

function linux(options: BackendOptions): Backend {
  const env = childEnv(options.env, [
    'HOME',
    'USER',
    'LOGNAME',
    'DBUS_SESSION_BUS_ADDRESS',
    'XDG_RUNTIME_DIR',
    'XDG_DATA_HOME',
    'XDG_CURRENT_DESKTOP',
    'DISPLAY',
    'WAYLAND_DISPLAY',
    'XAUTHORITY',
  ]);
  const exists = options.exists ?? existsSync;
  // MCP clients often start servers without the session variables; the user's bus has a standard place.
  if (env['DBUS_SESSION_BUS_ADDRESS'] === undefined && options.uid !== undefined) {
    const socket = `/run/user/${options.uid}/bus`;
    if (exists(socket)) env['DBUS_SESSION_BUS_ADDRESS'] = `unix:path=${socket}`;
  }
  const missing =
    'secret-tool is not installed (package libsecret-tools on Debian and Ubuntu, libsecret on Fedora and Arch).';
  const tool = (args: readonly string[], input = ''): CommandResult => {
    const file = SECRET_TOOL_PATHS.find((path) => exists(path));
    if (file === undefined) throw new KeychainError(missing);
    return ran(options.run({ file, args, input, env, cwd: '/' }), 'secret-tool', missing);
  };
  const item = (name: string): string[] => ['service', SERVICE, 'account', name];
  /** Why a command failed. A successful one may still warn on stderr (GLib, D-Bus), which means nothing. */
  const check = (r: CommandResult): void => {
    if (r.status === 0) return;
    if (
      /d-?bus|autolaunch|\$DISPLAY|org\.freedesktop\.secrets|ServiceUnknown|could not connect/i.test(r.stderr)
    )
      throw new KeychainError(NO_SECRET_SERVICE);
    if (/dismiss|denied|cancel/i.test(r.stderr))
      throw new KeychainError('The keyring prompt was dismissed or access was denied.');
    if (/locked/i.test(r.stderr)) throw new KeychainError(LOCKED);
    if (r.stderr.trim() !== '') throw new KeychainError(`secret-tool failed (exit ${r.status}).`);
  };
  const get = (name: string): string | undefined => {
    const r = tool(['lookup', ...item(name)]);
    if (r.status === 0) return r.stdout;
    check(r);
    if (r.status === 1) {
      // Silence means "no such item", but also a keyring that stays locked. `search` lists a locked item (without
      // its secret), so only whether it lists anything is looked at.
      const found = tool(['search', ...item(name)]);
      // A search that failed says nothing about whether the item exists.
      check(found);
      if (found.status !== 0) throw new KeychainError(`secret-tool failed (exit ${found.status}).`);
      if (found.stdout.trim() === '') return undefined;
      throw new KeychainError(LOCKED);
    }
    throw new KeychainError(`secret-tool failed (exit ${r.status}).`);
  };
  return {
    label: 'Secret Service keyring',
    get,
    set(name, value) {
      const r = tool(['store', `--label=${SERVICE} ${name}`, ...item(name)], value);
      check(r);
      if (r.status !== 0) throw new KeychainError(`secret-tool could not store the item (exit ${r.status}).`);
    },
    remove(name) {
      // `clear` says nothing about whether there was anything to remove.
      if (get(name) === undefined) return false;
      const r = tool(['clear', ...item(name)]);
      check(r);
      if (r.status !== 0)
        throw new KeychainError(`secret-tool could not delete the item (exit ${r.status}).`);
      return true;
    },
  };
}

// ---- Windows ---------------------------------------------------------------------------------------------------------

function windows(options: BackendOptions): Backend {
  const env = childEnv(options.env, [
    'SystemRoot',
    'SystemDrive',
    'TEMP',
    'TMP',
    'USERPROFILE',
    'APPDATA',
    'LOCALAPPDATA',
  ]);
  // Only a plain `X:\Folder` is taken from the environment; anything else falls back to the standard place.
  const given = options.env['SystemRoot'] ?? '';
  const root = /^[A-Za-z]:\\[A-Za-z0-9_ .-]+$/.test(given) ? given : 'C:\\Windows';
  env['SystemRoot'] = root;
  const file = `${root}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`;
  const args = [
    '-NoLogo',
    '-NoProfile',
    '-NonInteractive',
    '-EncodedCommand',
    Buffer.from(WINDOWS_SCRIPT, 'utf16le').toString('base64'),
  ];
  const call = (operation: 'get' | 'set' | 'delete', name: string, value = ''): CommandResult => {
    const r = ran(
      options.run({
        file,
        args,
        input: `${operation}\n${SERVICE}:${name}\n${value}\n`,
        env,
        cwd: `${root}\\System32`,
      }),
      'Windows PowerShell',
      `Windows PowerShell was not found at ${file}: Windows Credential Manager cannot be used.`,
    );
    if (r.status === 0 || r.status === 2) return r;
    const code = /win32=(\d+)/.exec(r.stderr)?.[1];
    if (code === '1312')
      throw new KeychainError(
        'Windows Credential Manager is not available to this logon session (for example over SSH or as a service).',
      );
    if (code === '5') throw new KeychainError('Windows denied access to Credential Manager.');
    throw new KeychainError(
      code === undefined
        ? `Windows PowerShell failed (exit ${r.status}). A policy that restricts PowerShell (constrained language mode, AppLocker) blocks this.`
        : `Windows Credential Manager failed (Windows error ${code}).`,
    );
  };
  return {
    label: 'Windows Credential Manager',
    get(name) {
      const r = call('get', name);
      return r.status === 2 ? undefined : r.stdout;
    },
    set(name, value) {
      if (call('set', name, value).status !== 0)
        throw new KeychainError('Windows Credential Manager did not store the item.');
    },
    remove(name) {
      return call('delete', name).status === 0;
    },
  };
}

export function backendFor(options: BackendOptions): Backend {
  if (options.platform === 'darwin') return macos(options);
  if (options.platform === 'linux') return linux(options);
  if (options.platform === 'win32') return windows(options);
  throw new KeychainError(
    'The OS keychain is supported on macOS, Windows and Linux only. Use an environment variable here.',
  );
}
