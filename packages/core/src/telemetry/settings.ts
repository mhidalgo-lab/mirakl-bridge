// SPDX-License-Identifier: Apache-2.0
// The telemetry settings of every host (ADR-0029). Off unless MB_OTEL is true. The standard OTEL_EXPORTER_OTLP_*
// variables are deliberately not read: variables set for other software on the machine must never switch telemetry on,
// pick its destination or send another system's API key somewhere. Messages name settings, never their values.
import { isLoopbackEndpoint } from '../mirakl/endpoints.ts';
import { Secret } from '../secret.ts';

export const TELEMETRY_ENV_KEYS = [
  'MB_OTEL',
  'MB_OTEL_ENDPOINT',
  'MB_OTEL_HEADERS',
  'MB_OTEL_SIGNALS',
  'MB_OTEL_TIMEOUT_MS',
  'MB_OTEL_INTERVAL_MS',
  'MB_OTEL_SERVICE_NAME',
] as const;

export const TELEMETRY_SIGNALS = ['traces', 'metrics', 'logs'] as const;
export type TelemetrySignal = (typeof TELEMETRY_SIGNALS)[number];

export interface TelemetrySettings {
  /** Base URL; `v1/traces`, `v1/metrics` and `v1/logs` are appended. No trailing slash. */
  readonly endpoint: string;
  /** Extra request headers (often an API key). */
  readonly headers: ReadonlyArray<readonly [name: string, value: Secret]>;
  readonly signals: readonly TelemetrySignal[];
  readonly timeoutMs: number;
  /** How often a long-running process exports (unused on Workers). */
  readonly intervalMs: number;
  readonly serviceName: string;
}

export class TelemetryConfigError extends Error {
  override readonly name = 'TelemetryConfigError';
}

const HEADER_NAME_RE = /^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,64}$/;
const HEADER_VALUE_RE = /^[\x20-\x7E]{1,2048}$/;
const RESERVED_HEADERS = new Set([
  'content-type',
  'content-length',
  'content-encoding',
  'host',
  'connection',
]);

const text = (v: string | undefined): string | undefined =>
  v === undefined || v.trim() === '' ? undefined : v.trim();

function boolean(name: string, value: string | undefined): boolean {
  const v = text(value)?.toLowerCase();
  if (v === undefined || ['false', 'no', '0', 'off'].includes(v)) return false;
  if (['true', 'yes', '1', 'on'].includes(v)) return true;
  throw new TelemetryConfigError(`${name} must be true or false.`);
}

function integer(name: string, value: string | undefined, def: number, min: number, max: number): number {
  const v = text(value);
  if (v === undefined) return def;
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max)
    throw new TelemetryConfigError(`${name} must be an integer from ${min} to ${max}.`);
  return n;
}

function endpointFrom(value: string | undefined): string {
  const v = text(value);
  if (v === undefined)
    throw new TelemetryConfigError(
      'MB_OTEL is on but MB_OTEL_ENDPOINT is not set. Set it to the OTLP/HTTP address of your collector, for example https://collector.example.com:4318.',
    );
  let url: URL;
  try {
    url = new URL(v);
  } catch {
    throw new TelemetryConfigError('MB_OTEL_ENDPOINT must be an absolute URL.');
  }
  if (url.username !== '' || url.password !== '' || url.search !== '' || url.hash !== '')
    throw new TelemetryConfigError(
      'MB_OTEL_ENDPOINT must not contain credentials, a query or a fragment. Put an API key in MB_OTEL_HEADERS.',
    );
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isLoopbackEndpoint(v)))
    throw new TelemetryConfigError(
      'MB_OTEL_ENDPOINT must use https (plain http only to 127.0.0.1, localhost or [::1]).',
    );
  return `${url.origin}${url.pathname}`.replace(/\/+$/, '');
}

/** `name=value,name2=value2`, values percent-encoded as in the OTLP exporter specification. */
function headersFrom(value: string | undefined): Array<readonly [string, Secret]> {
  const v = text(value);
  if (v === undefined) return [];
  const bad = () =>
    new TelemetryConfigError(
      'MB_OTEL_HEADERS must be name=value pairs separated by commas (percent-encode commas in values), without Content-Type, Content-Length, Content-Encoding, Host or Connection.',
    );
  return v
    .split(',')
    .filter((pair) => pair.trim() !== '')
    .map((pair) => {
      const at = pair.indexOf('=');
      const name = pair.slice(0, at).trim();
      let decoded: string;
      try {
        decoded = decodeURIComponent(pair.slice(at + 1).trim());
      } catch {
        throw bad();
      }
      if (
        at < 1 ||
        !HEADER_NAME_RE.test(name) ||
        RESERVED_HEADERS.has(name.toLowerCase()) ||
        !HEADER_VALUE_RE.test(decoded)
      )
        throw bad();
      return [name, new Secret(decoded)] as const;
    });
}

function signalsFrom(value: string | undefined): TelemetrySignal[] {
  const v = text(value);
  if (v === undefined) return [...TELEMETRY_SIGNALS];
  const names = v
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (names.length === 0 || names.some((n) => !(TELEMETRY_SIGNALS as readonly string[]).includes(n)))
    throw new TelemetryConfigError(
      `MB_OTEL_SIGNALS must be a comma-separated list of ${TELEMETRY_SIGNALS.join(', ')}.`,
    );
  return TELEMETRY_SIGNALS.filter((s) => names.includes(s));
}

/** The settings, or undefined when telemetry is off (the other MB_OTEL_* settings are then ignored). */
export function parseTelemetrySettings(
  env: Readonly<Record<string, string | undefined>>,
): TelemetrySettings | undefined {
  if (!boolean('MB_OTEL', env['MB_OTEL'])) return undefined;
  const serviceName = text(env['MB_OTEL_SERVICE_NAME']) ?? 'mirakl-bridge';
  if (!/^[A-Za-z0-9._-]{1,64}$/.test(serviceName))
    throw new TelemetryConfigError(
      'MB_OTEL_SERVICE_NAME must be at most 64 letters, digits, dots, dashes or underscores.',
    );
  return Object.freeze({
    endpoint: endpointFrom(env['MB_OTEL_ENDPOINT']),
    headers: headersFrom(env['MB_OTEL_HEADERS']),
    signals: signalsFrom(env['MB_OTEL_SIGNALS']),
    timeoutMs: integer('MB_OTEL_TIMEOUT_MS', env['MB_OTEL_TIMEOUT_MS'], 5_000, 100, 10_000),
    intervalMs: integer('MB_OTEL_INTERVAL_MS', env['MB_OTEL_INTERVAL_MS'], 10_000, 1_000, 300_000),
    serviceName,
  });
}
