// SPDX-License-Identifier: Apache-2.0
// Central secret redaction (THREAT_MODEL T3). Every log line and error message passes through it. Every pattern is
// linear in its input (bounded repetition), because upstream text reaches it and must not be able to stall it.

export const REDACTED = '[REDACTED]';

const VALUE_PATTERNS: ReadonlyArray<[RegExp, (match: string, ...groups: string[]) => string]> = [
  // Bearer credentials in headers or messages.
  [/\b(Bearer)\s+[A-Za-z0-9._~+/=:-]{8,}/gi, (_m, scheme) => `${scheme} ${REDACTED}`],
  // key/value assignments: x-api-key: v, apiKey=v, MB_API_KEY=v, private_key=v, x-gw-signature: v.
  [
    /([A-Za-z0-9_.-]{0,40}?(?:api[_-]?key|private[_-]?key|passw(?:or)?d|secret|token|credentials?|signature|cookie))("?\s*(?:[:=]|%3[DdAa])\s*"?)([^\s",;}&]+)/gi,
    (_m, name, sep) => `${name}${sep}${REDACTED}`,
  ],
];

const FREE_TEXT_PATTERNS: ReadonlyArray<[RegExp, string]> = [
  // JSON web tokens (the admin API's signed gateway tokens), also one cut short at the end of the text.
  [
    /(?<![A-Za-z0-9_-])eyJ[A-Za-z0-9_-]{8,}\.(?:[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*|[A-Za-z0-9_-]*$)/g,
    '[REDACTED_JWT]',
  ],
  // PEM private key bodies.
  [
    /-----BEGIN [A-Z ]{0,20}PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]{0,20}PRIVATE KEY-----|$)/g,
    '[REDACTED_PEM]',
  ],
  // This server's own secrets, anywhere in text: device and admin tokens (ADR-0018, mbd_ and mba_) and the OAuth
  // code, access token, refresh token and client secret (ADR-0023, mbc_, mbo_, mbr_, mbs_), 43 base64url characters.
  // Also straight after a percent escape (`code%3Dmbc_`, `%20mbo_`, escaped twice or more), as in a logged URL.
  [
    /(?:(?<![A-Za-z0-9_-])|(?<=%(?:25){0,3}[0-9A-Fa-f]{2}))mb[dacors]_[A-Za-z0-9_-]{43}(?![A-Za-z0-9_-])/g,
    '[REDACTED_TOKEN]',
  ],
  // Credentials in URLs: scheme://user:password@host.
  [/([a-z][a-z0-9+.-]{0,31}:\/\/)[^\s/:@]+:[^\s/@]+@/gi, '$1[REDACTED]@'],
];

/** Removes secrets from free text. Values registered with `withKnownSecrets` are removed wherever they appear. */
export function redact(text: string, known: readonly string[] = []): string {
  let out = text;
  for (const secret of known) {
    if (secret.length >= 8) out = out.split(secret).join(REDACTED);
  }
  for (const [re, replace] of VALUE_PATTERNS) out = out.replace(re, replace as never);
  for (const [re, replace] of FREE_TEXT_PATTERNS) out = out.replace(re, replace);
  return out;
}

const SECRET_KEY_RE =
  /api[_-]?key|private[_-]?key|passw(?:or)?d|secret|token|authorization|signature|cookie/i;

/** Redacts a structured value: secret-looking keys lose their value, strings are redacted, depth is bounded. */
export function redactValue(value: unknown, depth = 0): unknown {
  if (depth > 8) return '[DEPTH]';
  if (typeof value === 'string') return redact(value);
  if (value instanceof Error) return { name: value.name, message: redact(value.message) };
  if (Array.isArray(value)) return value.slice(0, 50).map((v) => redactValue(v, depth + 1));
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = SECRET_KEY_RE.test(k) ? REDACTED : redactValue(v, depth + 1);
    }
    return out;
  }
  return value;
}
