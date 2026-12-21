// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import {
  newOAuthSecret,
  parseAuthorizationRequest,
  parseClientAuthentication,
  parseRevocationRequest,
  parseTokenRequest,
} from '../../src/index.ts';

const O = 'https://bridge.example.com';
const CID = 'https://client.example.com/metadata.json';
const CHALLENGE = 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM';
const VERIFIER = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk';
const good = (): Record<string, string> => ({
  response_type: 'code',
  client_id: CID,
  redirect_uri: 'https://client.example.com/cb',
  state: 'xyz',
  code_challenge: CHALLENGE,
  code_challenge_method: 'S256',
  resource: `${O}/w/main/mcp`,
  scope: 'mirakl:read',
});
const q = (o: Record<string, string | string[] | undefined>): URLSearchParams => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(o)) {
    if (v === undefined) continue;
    for (const x of Array.isArray(v) ? v : [v]) p.append(k, x);
  }
  return p;
};
const parse = (o: Record<string, string | string[] | undefined>, testMode = false) =>
  parseAuthorizationRequest(q(o), { origin: O, testMode });

describe('parseAuthorizationRequest', () => {
  it('parses a good request', () => {
    expect(parse(good())).toEqual({
      ok: true,
      value: {
        responseType: 'code',
        clientId: CID,
        redirectUri: 'https://client.example.com/cb',
        state: 'xyz',
        codeChallenge: CHALLENGE,
        codeChallengeMethod: 'S256',
        resource: `${O}/w/main/mcp`,
        slug: 'main',
        wantsWrite: false,
        scope: 'mirakl:read',
      },
    });
  });
  it('makes state and scope optional, and ignores unknown scopes and parameters', () => {
    const r = parse({ ...good(), state: undefined, scope: 'mirakl:write openid', extra: 'x' });
    expect(r.ok && r.value.state).toBeUndefined();
    expect(r.ok && r.value.scope).toBe('mirakl:read');
    expect(parse({ ...good(), scope: undefined }).ok).toBe(true);
  });
  it('accepts DCR client ids and loopback test clients', () => {
    expect(parse({ ...good(), client_id: `dcr_${'A'.repeat(22)}` }).ok).toBe(true);
    const lb = { ...good(), client_id: 'http://127.0.0.1:9000/c.json' };
    expect(parse(lb, true).ok).toBe(true);
    expect(parse(lb, false)).toMatchObject({ ok: false, stage: 'page', reason: 'invalid_client_id' });
  });
  it('answers with a page before the client and redirect_uri can be trusted', () => {
    const page = (o: Record<string, string | string[] | undefined>, reason: string) =>
      expect(parse(o)).toEqual({ ok: false, stage: 'page', error: 'invalid_request', reason });
    page({ ...good(), client_id: undefined }, 'missing_client_id');
    page({ ...good(), client_id: '' }, 'missing_client_id');
    page({ ...good(), client_id: [CID, CID] }, 'duplicate_parameter');
    page({ ...good(), client_id: 'not a url' }, 'invalid_client_id');
    page({ ...good(), client_id: 'https://client.example.com/' }, 'invalid_client_id');
    page({ ...good(), client_id: `https://client.example.com/${'a'.repeat(300)}` }, 'invalid_client_id');
    page({ ...good(), client_id: 'dcr_short' }, 'invalid_client_id');
    page({ ...good(), redirect_uri: undefined }, 'missing_redirect_uri');
    page({ ...good(), redirect_uri: '' }, 'missing_redirect_uri');
    page({ ...good(), redirect_uri: ['https://a.example/x', 'https://a.example/y'] }, 'duplicate_parameter');
    for (const bad of [
      'https://a.example@evil.test/cb',
      'http://localhost.evil.com/cb',
      'HTTP://127.0.0.1/cb',
      'javascript:alert(1)',
      'https://a.example/cb#f',
      '/relative',
      'https://a.example/\r\n',
    ]) {
      page({ ...good(), redirect_uri: bad }, 'invalid_redirect_uri');
    }
    // problems elsewhere do not matter until the redirect target is trusted
    page(
      { ...good(), client_id: undefined, response_type: 'token', code_challenge: undefined },
      'missing_client_id',
    );
  });
  it('answers with a redirect for the rest, with what the redirect needs', () => {
    const redirect = (o: Record<string, string | string[] | undefined>, error: string) => {
      const r = parse(o);
      expect(r).toMatchObject({
        ok: false,
        stage: 'redirect',
        error,
        clientId: CID,
        redirectUri: 'https://client.example.com/cb',
      });
      expect(typeof (r as { errorDescription: string }).errorDescription).toBe('string');
      return r as { state?: string };
    };
    expect(redirect({ ...good(), response_type: undefined }, 'invalid_request').state).toBe('xyz');
    redirect({ ...good(), response_type: 'token' }, 'unsupported_response_type');
    redirect({ ...good(), response_type: 'code token' }, 'unsupported_response_type');
    redirect({ ...good(), response_type: 'CODE' }, 'unsupported_response_type');
    redirect({ ...good(), code_challenge: undefined }, 'invalid_request');
    redirect({ ...good(), code_challenge: CHALLENGE.slice(1) }, 'invalid_request');
    redirect({ ...good(), code_challenge: `${CHALLENGE}=` }, 'invalid_request');
    redirect({ ...good(), code_challenge_method: undefined }, 'invalid_request');
    redirect({ ...good(), code_challenge_method: 'plain' }, 'invalid_request');
    redirect({ ...good(), code_challenge_method: 's256' }, 'invalid_request');
    redirect({ ...good(), resource: undefined }, 'invalid_target');
    redirect({ ...good(), resource: '' }, 'invalid_target');
    redirect({ ...good(), resource: `${O}/w/Main/mcp` }, 'invalid_target');
    redirect({ ...good(), resource: `${O}/w/main/mcp/` }, 'invalid_target');
    redirect({ ...good(), resource: 'https://other.example.com/w/main/mcp' }, 'invalid_target');
    redirect({ ...good(), resource: `${O}/${'a'.repeat(3000)}` }, 'invalid_target');
    redirect({ ...good(), scope: 'x'.repeat(600) }, 'invalid_request');
  });
  it('refuses repeated parameters (RFC 6749 section 3.1)', () => {
    for (const name of [
      'response_type',
      'code_challenge',
      'code_challenge_method',
      'resource',
      'scope',
      'state',
    ]) {
      const v = good()[name] as string;
      const r = parse({ ...good(), [name]: [v, v] });
      expect(r, name).toMatchObject({ ok: false, stage: 'redirect', error: 'invalid_request' });
      // a repeated state is not echoed
      if (name === 'state') expect((r as { state?: string }).state).toBeUndefined();
    }
  });
  it('drops an unusable state instead of echoing it', () => {
    for (const s of ['x'.repeat(513), 'a\nb', 'a\tb', 'é']) {
      const r = parse({ ...good(), state: s });
      expect(r).toMatchObject({ ok: false, stage: 'redirect', error: 'invalid_request' });
      expect((r as { state?: string }).state).toBeUndefined();
    }
    expect(parse({ ...good(), state: 'x'.repeat(512) }).ok).toBe(true);
    // RFC 6749 appendix A.5: %x20-7E, spaces included.
    expect(parse({ ...good(), state: 'a b  c' })).toMatchObject({ ok: true, value: { state: 'a b  c' } });
  });
});

const CODE = newOAuthSecret('code');
const REFRESH = newOAuthSecret('refresh');
const SECRET = newOAuthSecret('client_secret');
const basic = (id: string, secret: string): string =>
  `Basic ${btoa(`${encodeURIComponent(id)}:${encodeURIComponent(secret)}`)}`;
const codeForm = (o: Record<string, string | string[] | undefined> = {}) =>
  q({
    grant_type: 'authorization_code',
    code: CODE,
    redirect_uri: 'https://client.example.com/cb',
    code_verifier: VERIFIER,
    client_id: CID,
    ...o,
  });
const refreshForm = (o: Record<string, string | string[] | undefined> = {}) =>
  q({ grant_type: 'refresh_token', refresh_token: REFRESH, client_id: CID, ...o });
const err = (r: { ok: boolean }) => (r.ok ? 'ok' : (r as unknown as { error: string }).error);

describe('parseTokenRequest', () => {
  it('parses an authorization_code request from a public client', () => {
    expect(parseTokenRequest(codeForm(), null)).toEqual({
      ok: true,
      value: {
        grantType: 'authorization_code',
        code: CODE,
        redirectUri: 'https://client.example.com/cb',
        codeVerifier: VERIFIER,
        client: { method: 'none', clientId: CID },
      },
    });
    const withResource = parseTokenRequest(codeForm({ resource: `${O}/w/main/mcp` }), null);
    expect(withResource.ok && withResource.value.resource).toBe(`${O}/w/main/mcp`);
  });
  it('parses a refresh_token request', () => {
    expect(parseTokenRequest(refreshForm({ scope: 'mirakl:write' }), null)).toEqual({
      ok: true,
      value: { grantType: 'refresh_token', refreshToken: REFRESH, client: { method: 'none', clientId: CID } },
    });
  });
  it('extracts client_secret_basic, form-decoding the pair', () => {
    const id = `dcr_${'A'.repeat(22)}`;
    const r = parseTokenRequest(refreshForm({ client_id: undefined }), basic(id, SECRET));
    expect(r.ok && r.value.client).toEqual({
      method: 'client_secret_basic',
      clientId: id,
      clientSecret: SECRET,
    });
    // lower-case scheme, same client_id in the body tolerated
    const again = parseTokenRequest(
      refreshForm({ client_id: id }),
      basic(id, SECRET).replace('Basic', 'basic'),
    );
    expect(again.ok).toBe(true);
    // a plus and a percent escape in the id
    const odd = parseClientAuthentication(q({}), `Basic ${btoa(`a%2Bb:${encodeURIComponent(SECRET)}`)}`);
    expect(odd.ok && odd.value.clientId).toBe('a+b');
  });
  it('reads Basic with an empty secret as "none" authentication that names the client', () => {
    const id = `dcr_${'A'.repeat(22)}`;
    const r = parseTokenRequest(refreshForm({ client_id: undefined }), basic(id, ''));
    expect(r.ok && r.value.client).toEqual({ method: 'none', clientId: id });
    // a body secret beside it, or another body client_id, is still two methods at once
    expect(
      err(parseTokenRequest(refreshForm({ client_id: undefined, client_secret: SECRET }), basic(id, ''))),
    ).toBe('invalid_request');
    expect(err(parseTokenRequest(refreshForm({ client_id: 'dcr_other' }), basic(id, '')))).toBe(
      'invalid_request',
    );
    // an empty id is no client
    expect(err(parseTokenRequest(refreshForm({ client_id: undefined }), `Basic ${btoa(':')}`))).toBe(
      'invalid_client',
    );
    // a wrong-shaped secret stays refused
    expect(err(parseTokenRequest(refreshForm({ client_id: undefined }), basic(id, 'nope')))).toBe(
      'invalid_client',
    );
  });
  it('extracts client_secret_post', () => {
    const id = `dcr_${'A'.repeat(22)}`;
    const r = parseTokenRequest(refreshForm({ client_id: id, client_secret: SECRET }), null);
    expect(r.ok && r.value.client).toEqual({
      method: 'client_secret_post',
      clientId: id,
      clientSecret: SECRET,
    });
  });
  it('refuses two client authentication methods at once', () => {
    const id = `dcr_${'A'.repeat(22)}`;
    expect(
      err(parseTokenRequest(refreshForm({ client_id: id, client_secret: SECRET }), basic(id, SECRET))),
    ).toBe('invalid_request');
    expect(err(parseTokenRequest(refreshForm({ client_id: 'dcr_other' }), basic(id, SECRET)))).toBe(
      'invalid_request',
    );
  });
  it('refuses bad client authentication', () => {
    for (const h of [
      'Bearer abc',
      'Basic',
      'Basic !!!',
      `Basic ${btoa('nocolon')}`,
      `Basic ${btoa(':secret')}`,
      `Basic ${btoa('id:%ZZ')}`,
      `Basic ${btoa('id:short')}`,
      `Basic ${'A'.repeat(2000)}`,
      'Basic  ',
    ]) {
      expect(err(parseTokenRequest(refreshForm({ client_id: undefined }), h)), h).toBe('invalid_client');
    }
    expect(err(parseTokenRequest(refreshForm({ client_id: undefined }), null))).toBe('invalid_client');
    expect(err(parseTokenRequest(refreshForm({ client_id: '' }), null))).toBe('invalid_client');
    expect(err(parseTokenRequest(refreshForm({ client_id: 'x'.repeat(257) }), null))).toBe('invalid_client');
    expect(err(parseTokenRequest(refreshForm({ client_id: 'a b' }), null))).toBe('invalid_client');
    expect(err(parseTokenRequest(refreshForm({ client_secret: 'short' }), null))).toBe('invalid_client');
    expect(err(parseTokenRequest(refreshForm({ client_id: [CID, CID] }), null))).toBe('invalid_request');
    expect(err(parseTokenRequest(refreshForm({ client_secret: [SECRET, SECRET] }), null))).toBe(
      'invalid_request',
    );
  });
  it('refuses grant types', () => {
    expect(err(parseTokenRequest(q({ client_id: CID }), null))).toBe('invalid_request');
    expect(err(parseTokenRequest(q({ client_id: CID, grant_type: '' }), null))).toBe('invalid_request');
    expect(
      err(parseTokenRequest(q({ client_id: CID, grant_type: ['refresh_token', 'refresh_token'] }), null)),
    ).toBe('invalid_request');
    for (const g of [
      'password',
      'client_credentials',
      'implicit',
      'urn:ietf:params:oauth:grant-type:device_code',
      'Authorization_Code',
      'code',
    ]) {
      expect(err(parseTokenRequest(q({ client_id: CID, grant_type: g }), null)), g).toBe(
        'unsupported_grant_type',
      );
    }
  });
  it('checks the fields of authorization_code', () => {
    for (const name of ['code', 'redirect_uri', 'code_verifier']) {
      expect(err(parseTokenRequest(codeForm({ [name]: undefined }), null)), name).toBe('invalid_request');
      expect(err(parseTokenRequest(codeForm({ [name]: '' }), null)), name).toBe('invalid_request');
      expect(err(parseTokenRequest(codeForm({ [name]: [CODE, CODE] }), null)), name).toBe('invalid_request');
    }
    expect(err(parseTokenRequest(codeForm({ code: REFRESH }), null))).toBe('invalid_grant');
    expect(err(parseTokenRequest(codeForm({ code: 'mbc_short' }), null))).toBe('invalid_grant');
    expect(err(parseTokenRequest(codeForm({ code_verifier: 'short' }), null))).toBe('invalid_grant');
    expect(err(parseTokenRequest(codeForm({ code_verifier: `${VERIFIER}+` }), null))).toBe('invalid_grant');
    expect(err(parseTokenRequest(codeForm({ code: 'x'.repeat(65) }), null))).toBe('invalid_request');
    expect(err(parseTokenRequest(codeForm({ code_verifier: 'a'.repeat(129) }), null))).toBe(
      'invalid_request',
    );
    expect(err(parseTokenRequest(codeForm({ redirect_uri: 'x'.repeat(513) }), null))).toBe('invalid_request');
    expect(err(parseTokenRequest(codeForm({ resource: 'x'.repeat(2049) }), null))).toBe('invalid_request');
    expect(err(parseTokenRequest(codeForm({ resource: [`${O}/w/a/mcp`, `${O}/w/b/mcp`] }), null))).toBe(
      'invalid_request',
    );
  });
  it('checks the fields of refresh_token', () => {
    expect(err(parseTokenRequest(refreshForm({ refresh_token: undefined }), null))).toBe('invalid_request');
    expect(err(parseTokenRequest(refreshForm({ refresh_token: CODE }), null))).toBe('invalid_grant');
    expect(err(parseTokenRequest(refreshForm({ refresh_token: newOAuthSecret('access') }), null))).toBe(
      'invalid_grant',
    );
    expect(err(parseTokenRequest(refreshForm({ refresh_token: [REFRESH, REFRESH] }), null))).toBe(
      'invalid_request',
    );
  });
});

describe('parseRevocationRequest', () => {
  const form = (o: Record<string, string | string[] | undefined> = {}) =>
    q({ token: REFRESH, client_id: CID, ...o });
  it('parses', () => {
    expect(parseRevocationRequest(form({ token_type_hint: 'refresh_token' }), null)).toEqual({
      ok: true,
      value: {
        token: REFRESH,
        tokenKind: 'refresh',
        hint: 'refresh_token',
        client: { method: 'none', clientId: CID },
      },
    });
    const access = newOAuthSecret('access');
    const r = parseRevocationRequest(form({ token: access, token_type_hint: 'weird' }), null);
    expect(r.ok && r.value).toEqual({
      token: access,
      tokenKind: 'access',
      client: { method: 'none', clientId: CID },
    });
    const unknown = parseRevocationRequest(form({ token: 'whatever' }), null);
    expect(unknown.ok && unknown.value.tokenKind).toBeUndefined();
  });
  it('authenticates confidential clients', () => {
    const id = `dcr_${'A'.repeat(22)}`;
    const r = parseRevocationRequest(q({ token: REFRESH }), basic(id, SECRET));
    expect(r.ok && r.value.client.method).toBe('client_secret_basic');
  });
  it('refuses bad requests', () => {
    expect(err(parseRevocationRequest(form({ token: undefined }), null))).toBe('invalid_request');
    expect(err(parseRevocationRequest(form({ token: '' }), null))).toBe('invalid_request');
    expect(err(parseRevocationRequest(form({ token: 'x'.repeat(513) }), null))).toBe('invalid_request');
    expect(err(parseRevocationRequest(form({ token: [REFRESH, REFRESH] }), null))).toBe('invalid_request');
    expect(err(parseRevocationRequest(form({ token_type_hint: ['a', 'b'] }), null))).toBe('invalid_request');
    expect(err(parseRevocationRequest(form({ client_id: undefined }), null))).toBe('invalid_client');
  });
});
