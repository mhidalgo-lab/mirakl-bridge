// SPDX-License-Identifier: Apache-2.0
// Property: a secret never reaches a log line, whether it is wrapped in Secret, stored under a secret-looking name
// or one of this server's tokens inside free text (AGENTS.md rules 4 and 5; THREAT_MODEL T2, T48).
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { createLogger, Secret } from '../src/index.ts';
import { fuzz, fuzzTimeout, hostileText } from './fuzz.ts';

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
const chars = (length: number) =>
  fc.string({ unit: fc.constantFrom(...ALPHABET), minLength: length, maxLength: length });
/** Long enough and odd enough that it can only be in a line because it leaked. */
const secret = chars(30).map((s) => `ZQ9${s}`);

const lines = (write: (log: ReturnType<typeof createLogger>) => void): string => {
  const out: string[] = [];
  write(createLogger({ level: 'debug', sink: (line) => void out.push(line) }));
  expect(out.length).toBeGreaterThan(0);
  return out.join('\n');
};

describe('fuzz: secrets in logs', () => {
  it(
    'keeps a Secret out wherever it sits in the fields, and out of every conversion',
    () => {
      fc.assert(
        fc.property(secret, fc.anything({ maxDepth: 2 }), hostileText(), (value, other, key) => {
          const s = new Secret(value);
          const nested = { a: [{ [key]: s }], s, list: [s], text: `${s}`, other, error: new Error(`${s}`) };
          const out = lines((log) => log.child({ base: s }).warn(`key ${s}`, nested as never));
          expect(out).not.toContain(value);
          expect(`${JSON.stringify(nested.a)}${String(s)}${s.hint().slice(1, -4)}`).not.toContain(value);
          expect(s.hint().length).toBeLessThanOrEqual(5);
        }),
        fuzz(300),
      );
    },
    fuzzTimeout,
  );

  it(
    'redacts secrets by the name of their field, and the value of an assignment or a bearer header',
    () => {
      const name = fc.constantFrom(
        'apiKey',
        'api_key',
        'x-api-key',
        'password',
        'client_secret',
        'access_token',
        'Authorization',
        'cookie',
        'signature',
        'MB_MASTER_KEY_SECRET',
        'private_key',
      );
      fc.assert(
        fc.property(
          name,
          secret,
          fc.constantFrom('=', ': ', '":"'),
          hostileText(3),
          (field, value, sep, around) => {
            const assignment = /authorization|x-api/i.test(field)
              ? `Bearer ${value}`
              : `${field}${sep}${value}`;
            const out = lines((log) =>
              log.error(`${around} ${assignment}`, {
                [field]: value,
                deep: [{ [field]: value }],
                note: assignment,
              }),
            );
            expect(out).not.toContain(value);
          },
        ),
        fuzz(500),
      );
    },
    fuzzTimeout,
  );

  it(
    'redacts every kind of token this server issues, wherever it appears in text',
    () => {
      const token = fc
        .tuple(fc.constantFrom('mbd_', 'mba_', 'mbc_', 'mbo_', 'mbr_', 'mbs_'), chars(43))
        .map(([p, body]) => `${p}${body}`);
      // Anything but a character that would make it one longer word.
      const edge = fc.constantFrom('', ' ', '"', "'", '(', ')', ':', '=', '/', '.', ',', '\n', '?t=', '<');
      fc.assert(
        fc.property(token, edge, edge, (value, before, after) => {
          const text = `seen ${before}${value}${after} here`;
          const out = lines((log) => log.info(text, { where: text, list: [text], error: new Error(text) }));
          expect(out).not.toContain(value.slice(4));
        }),
        fuzz(500),
      );
    },
    fuzzTimeout,
  );
});
