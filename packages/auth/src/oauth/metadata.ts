// SPDX-License-Identifier: Apache-2.0
// The discovery documents of ADR-0023: RFC 8414 authorization server metadata, RFC 9728 protected resource metadata and
// the `WWW-Authenticate` challenge of the MCP endpoints.
import { isWorkspaceSlug, protectedResourceMetadataUrl, resourceFor } from './resource.ts';
import { OAUTH_SCOPE, OAUTH_SCOPES_SUPPORTED } from './tokens.ts';

export function authorizationServerMetadata(
  origin: string,
  options: { readonly dcr: boolean },
): Record<string, unknown> {
  const methods = options.dcr ? ['none', 'client_secret_basic', 'client_secret_post'] : ['none'];
  return {
    issuer: origin,
    authorization_endpoint: `${origin}/oauth/authorize`,
    token_endpoint: `${origin}/oauth/token`,
    revocation_endpoint: `${origin}/oauth/revoke`,
    ...(options.dcr ? { registration_endpoint: `${origin}/oauth/register` } : {}),
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: methods,
    revocation_endpoint_auth_methods_supported: methods,
    scopes_supported: [...OAUTH_SCOPES_SUPPORTED],
    client_id_metadata_document_supported: true,
    authorization_response_iss_parameter_supported: true,
  };
}

export function protectedResourceMetadata(origin: string, slug: string): Record<string, unknown> {
  return {
    resource: resourceFor(origin, slug),
    authorization_servers: [origin],
    scopes_supported: [...OAUTH_SCOPES_SUPPORTED],
    bearer_methods_supported: ['header'],
  };
}

const quote = (value: string): string => `"${value.replace(/[\\"]/g, '\\$&')}"`;

/**
 * The `WWW-Authenticate` value of a 401 from an MCP endpoint. `slug` may be absent or malformed (the route refuses it
 * with the same 401); then there is no metadata URL to name and the challenge carries only the scope.
 */
export function wwwAuthenticate(
  origin: string,
  slug: string | undefined,
  options: { readonly invalidToken: boolean },
): string {
  const params: string[] = [];
  if (options.invalidToken) params.push(`error=${quote('invalid_token')}`);
  if (slug !== undefined && isWorkspaceSlug(slug)) {
    params.push(`resource_metadata=${quote(protectedResourceMetadataUrl(origin, slug))}`);
  }
  params.push(`scope=${quote(OAUTH_SCOPE)}`);
  return `Bearer ${params.join(', ')}`;
}

/** The `WWW-Authenticate` value of the 403 a read-only OAuth token gets for a write tool (RFC 6750 section 3.1). */
export function insufficientScope(origin: string, slug: string): string {
  return `Bearer error="insufficient_scope", scope="${OAUTH_SCOPES_SUPPORTED.join(' ')}", resource_metadata=${quote(protectedResourceMetadataUrl(origin, slug))}`;
}
