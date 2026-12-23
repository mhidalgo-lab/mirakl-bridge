// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it, vi } from 'vitest';
import {
  clientHostAllowed,
  IdentityConfigError,
  isCimdClientId,
  parseClientHostPatterns,
  sanitizeClientName,
  validateClientMetadataDocument,
  validateRegistrationRequest,
} from '../../src/index.ts';

const ID = 'https://client.example.com/oauth/metadata.json';

describe('linear time on hostile input', () => {
  it('handles 256-character adversarial identifiers and host patterns quickly', () => {
    const ids = [
      `https://${'a-'.repeat(120)}!`,
      `https://${'a'.repeat(240)}!/x`,
      `https://${'a.'.repeat(120)}-/x`,
      `https://${'a'.repeat(100)}.${'-'.repeat(100)}/x`,
    ].map((u) => u.slice(0, 256));
    const t0 = performance.now();
    for (let i = 0; i < 200; i++) {
      for (const u of ids) isCimdClientId(u);
      for (const e of [`${'a-'.repeat(120)}!.com`, `${'a'.repeat(250)}!`]) {
        try {
          parseClientHostPatterns(e);
        } catch {
          // refused, as expected
        }
      }
    }
    expect(performance.now() - t0).toBeLessThan(1000);
    for (const u of ids) expect(isCimdClientId(u)).toBe(false);
  });
});

describe('isCimdClientId', () => {
  it('accepts https URLs with a path', () => {
    for (const u of [
      ID,
      'https://client.example.com/x',
      'https://client.example.com/x/',
      'https://sub.client.example.com/a/b/c?v=1',
      'https://client.example.com/a..b',
      'https://client.example.com/.well-known/client',
      `https://client.example.com/${'a'.repeat(256 - 'https://client.example.com/'.length)}`,
    ]) {
      expect(isCimdClientId(u, { testMode: false }), u).toBe(true);
    }
  });
  it('refuses a host a URL parser cannot read at all', () => {
    // Which malformed names a parser rejects depends on the runtime (Node.js 24.24 reads "xn--a", 24.16 does not), so
    // the parser's answer is given here.
    const id = 'https://client.example.com/cb';
    expect(isCimdClientId(id)).toBe(true);
    const parser = vi.spyOn(URL, 'canParse').mockReturnValue(false);
    try {
      expect(isCimdClientId(id)).toBe(false);
    } finally {
      parser.mockRestore();
    }
  });

  it('refuses a host a URL parser reads as an IPv4 address, in hexadecimal too', () => {
    for (const id of [
      'https://127.0.0.0x1/meta.json',
      'https://0x7f.0x1/meta.json',
      'https://a.0X/meta.json',
    ])
      expect(isCimdClientId(id), id).toBe(false);
  });

  it('refuses everything else', () => {
    for (const u of [
      '',
      'https://client.example.com',
      'https://client.example.com/',
      'https://client.example.com?x=1',
      'https://client.example.com/#x',
      'https://client.example.com/x#frag',
      'https://user@client.example.com/x',
      'https://user:pw@client.example.com/x',
      'https://client.example.com@evil.test/x',
      'https://client.example.com:443/x',
      'https://client.example.com:8443/x',
      'https://client.example.com/a/./b',
      'https://client.example.com/a/../b',
      'https://client.example.com/a/%2e%2e/b',
      'https://client.example.com/a/%2E/b',
      'https://client.example.com/a/.%2e/b',
      'https://client.example.com/..',
      'https://client.example.com/.',
      'https://client.example.com/a\\b',
      'https://client.example.com/a b',
      'https://client.example.com/a\n',
      'http://client.example.com/x',
      'HTTPS://client.example.com/x',
      'https://localhost/x',
      'https://intranet/x',
      'https://127.0.0.1/x',
      'https://10.0.0.1/x',
      'https://[::1]/x',
      'https://[::1]:8443/x',
      'https://éxample.com/x',
      'https://-a.example.com/x',
      'https://client.example.com./x',
      'http://127.0.0.1:8080/x',
      'ftp://client.example.com/x',
      'dcr_abcdefghijklmnopqrstuv',
      `https://client.example.com/${'a'.repeat(257 - 'https://client.example.com/'.length)}`,
    ]) {
      expect(isCimdClientId(u, { testMode: false }), JSON.stringify(u)).toBe(false);
    }
  });
  it('accepts loopback http with a port only in test mode', () => {
    expect(isCimdClientId('http://127.0.0.1:8123/client.json', { testMode: true })).toBe(true);
    expect(isCimdClientId('http://127.0.0.1:8123/client.json', { testMode: false })).toBe(false);
    for (const u of [
      'http://127.0.0.1/client.json',
      'http://127.0.0.1:8123',
      'http://127.0.0.1:8123/',
      'http://127.0.0.1:0/x',
      'http://127.0.0.1:70000/x',
      'http://127.0.0.1:8123/../x',
      'http://localhost:8123/x',
      'http://127.0.0.1.evil.test:8123/x',
      'http://user@127.0.0.1:8123/x',
      'http://127.0.0.1:8123/x#f',
    ]) {
      expect(isCimdClientId(u, { testMode: true }), u).toBe(false);
    }
  });
});

describe('MB_OAUTH_CLIENT_HOSTS', () => {
  it('parses patterns', () => {
    expect(parseClientHostPatterns(undefined)).toEqual([]);
    expect(parseClientHostPatterns('  ')).toEqual([]);
    expect(parseClientHostPatterns('Client.Example.com, *.apps.example.org ,client.example.com')).toEqual([
      'client.example.com',
      '*.apps.example.org',
    ]);
  });
  it('names the variable on a bad entry', () => {
    for (const bad of [
      'https://client.example.com',
      'client.example.com/path',
      'client.example.com:8443',
      '*',
      '*.com',
      '*example.com',
      'a.*.example.com',
      'client.example.com,',
      ',',
      'two words.example.com',
      'localhost',
      '-a.example.com',
      'a..example.com',
      'éxample.com',
    ]) {
      let error: unknown;
      try {
        parseClientHostPatterns(bad);
      } catch (e) {
        error = e;
      }
      expect(error, bad).toBeInstanceOf(IdentityConfigError);
      expect((error as IdentityConfigError).variable).toBe('MB_OAUTH_CLIENT_HOSTS');
      expect((error as Error).message).toContain('MB_OAUTH_CLIENT_HOSTS');
    }
  });
  it('matches hosts', () => {
    expect(clientHostAllowed('anything.example', [])).toBe(true);
    const p = parseClientHostPatterns('client.example.com,*.apps.example.org');
    expect(clientHostAllowed('client.example.com', p)).toBe(true);
    expect(clientHostAllowed('CLIENT.example.com', p)).toBe(true);
    expect(clientHostAllowed('client.example.com:8443', p)).toBe(true);
    expect(clientHostAllowed('apps.example.org', p)).toBe(true);
    expect(clientHostAllowed('x.apps.example.org', p)).toBe(true);
    expect(clientHostAllowed('x.y.apps.example.org', p)).toBe(true);
    expect(clientHostAllowed('evilapps.example.org', p)).toBe(false);
    expect(clientHostAllowed('apps.example.org.evil.test', p)).toBe(false);
    expect(clientHostAllowed('sub.client.example.com', p)).toBe(false);
    expect(clientHostAllowed('example.org', p)).toBe(false);
  });
});

describe('sanitizeClientName', () => {
  it('cleans names', () => {
    expect(sanitizeClientName(undefined)).toBeUndefined();
    expect(sanitizeClientName('')).toBeUndefined();
    expect(sanitizeClientName('   \n\t ')).toBeUndefined();
    expect(sanitizeClientName('  Example   Client \n App ')).toBe('Example Client App');
    expect(sanitizeClientName('Exam\u0000ple')).toBe('Exam ple');
    expect(sanitizeClientName('Exam\u200bple')).toBe('Example'); // zero-width space (Cf)
    expect(sanitizeClientName('\u202eEvil\u202c Client')).toBe('Evil Client'); // bidi override
    expect(sanitizeClientName('a\u2066b\u2067c\u2068d\u2069e\u200ef\u200fg\u061ch')).toBe('abcdefgh');
    expect(sanitizeClientName('\u202e\u202c\u200b')).toBeUndefined();
    expect(sanitizeClientName('A\u2028B\u2029C')).toBe('A B C');
    expect(sanitizeClientName('\ue000\ud800x')).toBe('x');
    expect(sanitizeClientName(42)).toBeUndefined();
    expect(sanitizeClientName({})).toBeUndefined();
  });
  it('clips to 60 characters without splitting a pair', () => {
    expect(sanitizeClientName('a'.repeat(100))).toBe('a'.repeat(60));
    const emoji = sanitizeClientName('\u{1f600}'.repeat(100)) as string;
    expect(Array.from(emoji)).toHaveLength(60);
    expect(emoji.endsWith('\u{1f600}')).toBe(true);
    expect(sanitizeClientName(`${'a'.repeat(59)}  b`)).toBe(`${'a'.repeat(59)}`); // trailing space dropped after clip
    expect(sanitizeClientName('x'.repeat(100_000))).toHaveLength(60);
  });
});

describe('validateClientMetadataDocument', () => {
  const doc = (over: Record<string, unknown> = {}) => ({
    client_id: ID,
    client_name: 'Example Client',
    redirect_uris: ['https://client.example.com/cb', 'http://127.0.0.1/cb'],
    ...over,
  });
  const run = (j: unknown, id = ID) => validateClientMetadataDocument(j, id, { testMode: false });
  const code = (j: unknown) => {
    const r = run(j);
    return r.ok ? 'ok' : r.code;
  };

  it('accepts a valid document', () => {
    expect(run(doc())).toEqual({
      ok: true,
      value: {
        name: 'Example Client',
        redirectUris: ['https://client.example.com/cb', 'http://127.0.0.1/cb'],
        authMethod: 'none',
      },
    });
    expect(
      run(
        doc({
          token_endpoint_auth_method: 'none',
          grant_types: ['authorization_code', 'refresh_token'],
          response_types: ['code'],
          logo_uri: 'http://169.254.169.254/x',
          client_uri: 'javascript:alert(1)',
          unknown: 1,
        }),
      ).ok,
    ).toBe(true);
  });
  it('treats the name as optional and sanitises it', () => {
    const r = run(doc({ client_name: undefined }));
    expect(r.ok && 'name' in r.value).toBe(false);
    const s = run(doc({ client_name: '\u202eEvil\u202c' }));
    expect(s.ok && s.value.name).toBe('Evil');
    const n = run(doc({ client_name: 5 }));
    expect(n.ok && 'name' in n.value).toBe(false);
  });
  it('requires the same client_id byte for byte', () => {
    expect(code(doc({ client_id: `${ID}/` }))).toBe('client_id_mismatch');
    expect(code(doc({ client_id: ID.toUpperCase() }))).toBe('client_id_mismatch');
    expect(code(doc({ client_id: undefined }))).toBe('client_id_mismatch');
    expect(code(doc({ client_id: [ID] }))).toBe('client_id_mismatch');
    expect(run(doc(), 'https://client.example.com')).toEqual({ ok: false, code: 'invalid_document' });
  });
  it('requires a JSON object', () => {
    for (const j of [null, undefined, 'x', 1, [], [doc()], true]) expect(code(j)).toBe('invalid_document');
  });
  it('refuses a shared secret in the document', () => {
    expect(code(doc({ client_secret: 'x' }))).toBe('invalid_document');
    expect(code(doc({ client_secret_expires_at: 0 }))).toBe('invalid_document');
  });
  it('checks redirect_uris', () => {
    expect(code(doc({ redirect_uris: undefined }))).toBe('invalid_redirect_uris');
    expect(code(doc({ redirect_uris: [] }))).toBe('invalid_redirect_uris');
    expect(code(doc({ redirect_uris: 'https://client.example.com/cb' }))).toBe('invalid_redirect_uris');
    expect(code(doc({ redirect_uris: [1] }))).toBe('invalid_redirect_uris');
    expect(code(doc({ redirect_uris: ['https://client.example.com/cb', 'javascript:x'] }))).toBe(
      'invalid_redirect_uris',
    );
    expect(code(doc({ redirect_uris: ['http://client.example.com/cb'] }))).toBe('invalid_redirect_uris');
    const many = Array.from({ length: 11 }, (_, i) => `https://client.example.com/cb${i}`);
    expect(code(doc({ redirect_uris: many }))).toBe('invalid_redirect_uris');
    expect(code(doc({ redirect_uris: many.slice(0, 10) }))).toBe('ok');
  });
  it('checks the auth method, grant types and response types', () => {
    for (const m of ['client_secret_basic', 'client_secret_post', 'private_key_jwt', 'NONE', null, 5]) {
      expect(code(doc({ token_endpoint_auth_method: m }))).toBe('unsupported_auth_method');
    }
    for (const g of [
      ['password'],
      ['authorization_code', 'implicit'],
      ['client_credentials'],
      'authorization_code',
      [1],
    ]) {
      expect(code(doc({ grant_types: g }))).toBe('unsupported_grant_types');
    }
    expect(code(doc({ grant_types: ['refresh_token'] }))).toBe('ok');
    for (const r of [['token'], ['code', 'id_token'], 'code', ['']]) {
      expect(code(doc({ response_types: r }))).toBe('unsupported_response_types');
    }
  });
  it('accepts a test-mode loopback identifier only in test mode', () => {
    const id = 'http://127.0.0.1:9000/client.json';
    const d = { client_id: id, redirect_uris: ['http://127.0.0.1/cb'] };
    expect(validateClientMetadataDocument(d, id, { testMode: true }).ok).toBe(true);
    expect(validateClientMetadataDocument(d, id, { testMode: false }).ok).toBe(false);
  });
});

describe('validateRegistrationRequest', () => {
  const run = (j: unknown) => validateRegistrationRequest(j, { testMode: false });
  const code = (j: unknown) => {
    const r = run(j);
    return r.ok ? 'ok' : r.code;
  };
  const base = { redirect_uris: ['https://app.example.com/cb'] };
  it('accepts the subset', () => {
    expect(run({ ...base, client_name: ' My  App ', token_endpoint_auth_method: 'none' })).toEqual({
      ok: true,
      value: { name: 'My App', redirectUris: ['https://app.example.com/cb'], authMethod: 'none' },
    });
    for (const m of ['client_secret_basic', 'client_secret_post']) {
      const r = run({
        ...base,
        token_endpoint_auth_method: m,
        grant_types: ['authorization_code'],
        response_types: ['code'],
      });
      expect(r.ok && r.value.authMethod).toBe(m);
    }
    const dflt = run(base);
    expect(dflt.ok && dflt.value.authMethod).toBe('client_secret_basic'); // RFC 7591 default
    expect(run({ ...base, jwks_uri: 'x', software_id: 'y', contacts: [] }).ok).toBe(true);
  });
  it('names RFC 7591 errors', () => {
    for (const j of [null, 'x', [], 5]) expect(code(j)).toBe('invalid_client_metadata');
    expect(code({})).toBe('invalid_redirect_uri');
    expect(code({ redirect_uris: [] })).toBe('invalid_redirect_uri');
    expect(code({ redirect_uris: ['http://app.example.com/cb'] })).toBe('invalid_redirect_uri');
    expect(code({ redirect_uris: ['https://app.example.com/cb#f'] })).toBe('invalid_redirect_uri');
    expect(code({ redirect_uris: 'https://app.example.com/cb' })).toBe('invalid_redirect_uri');
    expect(code({ redirect_uris: Array.from({ length: 11 }, (_, i) => `https://a.example/${i}`) })).toBe(
      'invalid_redirect_uri',
    );
    expect(code({ ...base, token_endpoint_auth_method: 'private_key_jwt' })).toBe('invalid_client_metadata');
    expect(code({ ...base, token_endpoint_auth_method: 1 })).toBe('invalid_client_metadata');
    expect(code({ ...base, grant_types: ['implicit'] })).toBe('invalid_client_metadata');
    expect(code({ ...base, grant_types: 'authorization_code' })).toBe('invalid_client_metadata');
    expect(code({ ...base, response_types: ['token'] })).toBe('invalid_client_metadata');
    expect(code({ ...base, client_name: 7 })).toBe('invalid_client_metadata');
  });
});
