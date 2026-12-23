// SPDX-License-Identifier: Apache-2.0
// Property: what the OAuth validators accept is what a browser and `fetch` will read; arbitrary input never throws
// (ADR-0023; THREAT_MODEL T39, T41).
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { fuzz, fuzzTimeout, hostileText } from '../../../core/test/fuzz.ts';
import {
  clientHostAllowed,
  isCimdClientId,
  redirectUriMatches,
  validateClientMetadataDocument,
  validateRedirectUri,
  validateRegistrationRequest,
} from '../../src/index.ts';
import { cimdHost } from '../../src/oauth/client-id.ts';

const LOOPBACK = ['127.0.0.1', '[::1]', 'localhost'];
const scheme = fc.constantFrom(
  'https://',
  'http://',
  'HTTPS://',
  'https:',
  'javascript:',
  'data:',
  'file://',
  'ms-msdt:',
  'com.example.app:',
  'cursor://',
  '',
);
const host = fc.oneof(
  fc.constantFrom(
    'app.example.com',
    'localhost',
    'localhost.evil.example',
    '127.0.0.1',
    '127.0.0.1.evil.example',
    '[::1]',
    '[::ffff:127.0.0.1]',
    '127.0.0.0x1',
    '10.0.0.0XA',
    '0x7f.0x1',
    '1.2.3.4',
    'a.b',
    'a%2eb.example',
    'xn--a.example',
  ),
  fc.domain(),
  fc.ipV4(),
);
const uri = fc.oneof(
  { arbitrary: hostileText(), weight: 1 },
  {
    arbitrary: fc
      .tuple(
        scheme,
        fc.oneof(
          { arbitrary: fc.constant(''), weight: 6 },
          { arbitrary: fc.constantFrom('a@', 'evil.example\\@'), weight: 1 },
        ),
        host,
        fc.constantFrom('', '', ':8080', ':0', ':65536', ':443'),
        fc.constantFrom('/cb', '/meta.json', '', '/', '?x=1', '/a/../b', '/a/%2E%2e/b'),
        fc.oneof({ arbitrary: fc.constant(''), weight: 6 }, { arbitrary: hostileText(3), weight: 1 }),
      )
      .map((p) => p.join('')),
    weight: 9,
  },
);

describe('fuzz: redirect URIs', () => {
  it(
    'accepts only addresses that cannot run script, carry credentials or leave loopback over http',
    () => {
      fc.assert(
        fc.property(uri, (text) => {
          if (!validateRedirectUri(text).ok) return;
          expect(text).toMatch(/^[\x21-\x7e]{1,512}$/);
          expect(text).not.toMatch(/[\\#]/);
          const protocol = `${text.slice(0, text.indexOf(':'))}:`;
          expect([
            'javascript:',
            'data:',
            'file:',
            'vbscript:',
            'blob:',
            'ws:',
            'wss:',
            'ms-msdt:',
          ]).not.toContain(protocol);
          // A custom scheme is handed to the app as written; only web addresses must parse.
          if (protocol === 'http:' || protocol === 'https:') {
            const u = new URL(text);
            expect([u.username, u.password]).toEqual(['', '']);
            // The host a browser goes to is the host that was written.
            const written = text.slice(u.protocol.length + 2).split(/[/?]/)[0] as string;
            if (u.protocol === 'http:') {
              expect(LOOPBACK).toContain(u.hostname);
              expect(LOOPBACK).toContain(written.replace(/:[0-9]+$/, ''));
            }
          }
        }),
        fuzz(3000),
      );
    },
    fuzzTimeout,
  );

  it(
    'matches only the registered address, up to the port of loopback http',
    () => {
      fc.assert(
        fc.property(uri, uri, (registered, requested) => {
          if (!redirectUriMatches([registered], requested)) return;
          if (registered === requested) return;
          const a = new URL(registered);
          const b = new URL(requested);
          expect([a.protocol, b.protocol]).toEqual(['http:', 'http:']);
          expect([b.hostname, b.pathname, b.search]).toEqual([a.hostname, a.pathname, a.search]);
          expect(LOOPBACK).toContain(b.hostname);
        }),
        fuzz(3000),
      );
    },
    fuzzTimeout,
  );
});

describe('fuzz: client metadata', () => {
  it(
    'accepts as a client id only an https address whose written host is the host that is fetched',
    () => {
      fc.assert(
        fc.property(uri, fc.boolean(), (text, testMode) => {
          if (!isCimdClientId(text, { testMode })) return;
          const u = new URL(text);
          const written = cimdHost(text) as string;
          if (u.protocol === 'http:') {
            expect(testMode).toBe(true);
            expect(u.hostname).toBe('127.0.0.1');
            return;
          }
          expect(u.protocol).toBe('https:');
          expect([u.username, u.password, u.port, u.hash]).toEqual(['', '', '', '']);
          expect(u.hostname).toBe(written);
          expect(u.hostname).not.toMatch(/^\[|^[0-9.]+$/);
          expect(u.pathname.length).toBeGreaterThan(1);
          expect(clientHostAllowed(written, [written])).toBe(true);
        }),
        fuzz(3000),
      );
    },
    fuzzTimeout,
  );

  it(
    'never throws on arbitrary documents and registrations, and accepts only valid redirect URIs',
    () => {
      const field = fc.oneof(
        fc.jsonValue({ maxDepth: 2 }),
        uri,
        fc.array(uri, { maxLength: 3 }),
        fc.constantFrom('none', 'client_secret_basic', ['code'], ['authorization_code', 'refresh_token']),
      );
      const names = [
        'client_id',
        'client_name',
        'redirect_uris',
        'token_endpoint_auth_method',
        'grant_types',
        'response_types',
        'client_secret',
        'scope',
        '__proto__',
        'constructor',
      ];
      const document = fc.oneof(
        fc.anything({ maxDepth: 2 }),
        fc.record(Object.fromEntries(names.map((n) => [n, field])), { requiredKeys: [] }),
        fc.record({
          client_id: fc.constant('https://app.example.com/meta.json'),
          redirect_uris: fc.array(uri, { maxLength: 3 }),
          client_name: hostileText(),
        }),
      );
      fc.assert(
        fc.property(document, (doc) => {
          const cimd = validateClientMetadataDocument(doc, 'https://app.example.com/meta.json');
          const dcr = validateRegistrationRequest(doc);
          for (const result of [cimd, dcr]) {
            const uris =
              (result as { value?: { redirectUris?: readonly string[] } }).value?.redirectUris ?? [];
            for (const one of uris) expect(validateRedirectUri(one).ok).toBe(true);
          }
        }),
        fuzz(1500),
      );
    },
    fuzzTimeout,
  );
});
