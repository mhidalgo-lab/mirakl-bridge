// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import {
  authorizationServerMetadata,
  protectedResourceMetadata,
  protectedResourceMetadataUrl,
  resourceFor,
  slugFromResource,
  wwwAuthenticate,
} from '../../src/index.ts';

const O = 'https://bridge.example.com';

describe('resource', () => {
  it('builds and parses resource identifiers', () => {
    expect(resourceFor(O, 'main')).toBe(`${O}/w/main/mcp`);
    expect(slugFromResource(O, `${O}/w/main/mcp`)).toBe('main');
    expect(slugFromResource(O, `${O}/w/a/mcp`)).toBe('a');
    expect(slugFromResource(O, `${O}/w/a-b-9/mcp`)).toBe('a-b-9');
    expect(protectedResourceMetadataUrl(O, 'main')).toBe(
      `${O}/.well-known/oauth-protected-resource/w/main/mcp`,
    );
  });
  it('matches exactly', () => {
    for (const r of [
      '',
      `${O}/w/main/mcp/`,
      `${O}/w/main/mcp?x=1`,
      `${O}/w/main/mcp#x`,
      `${O}/w/Main/mcp`,
      `${O}/w/-main/mcp`,
      `${O}/w/main-/mcp`,
      `${O}/w/ma%69n/mcp`,
      `${O}/w//mcp`,
      `${O}/w/a/b/mcp`,
      `${O}/w/${'a'.repeat(41)}/mcp`,
      `${O}/w/main`,
      `${O}/mcp`,
      `${O}:443/w/main/mcp`,
      `http://bridge.example.com/w/main/mcp`,
      `https://bridge.example.com.evil.test/w/main/mcp`,
      `${O}/W/main/mcp`,
      ` ${O}/w/main/mcp`,
      `${O}/w/main/mcp `,
    ]) {
      expect(slugFromResource(O, r), JSON.stringify(r)).toBeUndefined();
    }
    expect(slugFromResource(O, `${O}/w/${'a'.repeat(40)}/mcp`)).toBe('a'.repeat(40));
    expect(slugFromResource('https://other.example.com', `${O}/w/main/mcp`)).toBeUndefined();
  });
  it('refuses to build from a malformed slug', () => {
    expect(() => resourceFor(O, '../x')).toThrow();
    expect(() => protectedResourceMetadataUrl(O, 'A')).toThrow();
  });
});

describe('metadata', () => {
  it('describes the authorization server', () => {
    const off = authorizationServerMetadata(O, { dcr: false });
    expect(off).toMatchObject({
      issuer: O,
      authorization_endpoint: `${O}/oauth/authorize`,
      token_endpoint: `${O}/oauth/token`,
      revocation_endpoint: `${O}/oauth/revoke`,
      response_types_supported: ['code'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none'],
      scopes_supported: ['mirakl:read', 'mirakl:write'],
      client_id_metadata_document_supported: true,
      authorization_response_iss_parameter_supported: true,
    });
    expect('registration_endpoint' in off).toBe(false);
    const on = authorizationServerMetadata(O, { dcr: true });
    expect(on['registration_endpoint']).toBe(`${O}/oauth/register`);
    expect(on['token_endpoint_auth_methods_supported']).toEqual([
      'none',
      'client_secret_basic',
      'client_secret_post',
    ]);
  });
  it('describes a protected resource', () => {
    expect(protectedResourceMetadata(O, 'main')).toEqual({
      resource: `${O}/w/main/mcp`,
      authorization_servers: [O],
      scopes_supported: ['mirakl:read', 'mirakl:write'],
      bearer_methods_supported: ['header'],
    });
  });
  it('builds the challenge', () => {
    const url = `${O}/.well-known/oauth-protected-resource/w/main/mcp`;
    expect(wwwAuthenticate(O, 'main', { invalidToken: false })).toBe(
      `Bearer resource_metadata="${url}", scope="mirakl:read"`,
    );
    expect(wwwAuthenticate(O, 'main', { invalidToken: true })).toBe(
      `Bearer error="invalid_token", resource_metadata="${url}", scope="mirakl:read"`,
    );
    // a malformed or missing slug leaves out the URL rather than quoting it
    for (const s of [undefined, '', '"; evil="x', 'A/../b']) {
      const h = wwwAuthenticate(O, s, { invalidToken: true });
      expect(h).toBe('Bearer error="invalid_token", scope="mirakl:read"');
    }
  });
  it('quotes values', () => {
    const h = wwwAuthenticate('https://a.example"x\\y', 'main', { invalidToken: false });
    expect(h).toContain('https://a.example\\"x\\\\y/.well-known');
  });
});
