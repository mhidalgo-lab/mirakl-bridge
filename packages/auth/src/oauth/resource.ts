// SPDX-License-Identifier: Apache-2.0
// Resource identifiers (RFC 8707, RFC 9728; ADR-0023): the MCP endpoint of a workspace, `<origin>/w/<slug>/mcp`.

/** Same pattern as the `/w/:slug/mcp` route of the HTTP app. */
export const WORKSPACE_SLUG_PATTERN: RegExp = /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/;

export const isWorkspaceSlug: (text: string) => boolean = (text: string): boolean =>
  WORKSPACE_SLUG_PATTERN.test(text);

function checkedSlug(slug: string): string {
  if (!isWorkspaceSlug(slug)) throw new RangeError('not a workspace slug');
  return slug;
}

export const resourceFor = (origin: string, slug: string): string => `${origin}/w/${checkedSlug(slug)}/mcp`;

/** The slug of a resource identifier that is exactly `resourceFor(origin, slug)`; undefined otherwise. */
export function slugFromResource(origin: string, resource: string): string | undefined {
  const prefix = `${origin}/w/`;
  const suffix = '/mcp';
  if (typeof resource !== 'string' || !resource.startsWith(prefix) || !resource.endsWith(suffix))
    return undefined;
  const slug = resource.slice(prefix.length, resource.length - suffix.length);
  return isWorkspaceSlug(slug) && resourceFor(origin, slug) === resource ? slug : undefined;
}

export const protectedResourceMetadataUrl = (origin: string, slug: string): string =>
  `${origin}/.well-known/oauth-protected-resource/w/${checkedSlug(slug)}/mcp`;
