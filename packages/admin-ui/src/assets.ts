// SPDX-License-Identifier: Apache-2.0
// Static assets of the panel (P4-03): compiled into the bundle (`assets.generated.ts`) so `serve` and the Worker serve
// the same bytes without a file system or a static-assets binding.
import { GENERATED_ASSETS } from './assets.generated.ts';
import { PERMISSIONS_POLICY } from './headers.ts';

export interface StaticAsset {
  /** Published file name, with a content hash (`panel.<hash>.css`). */
  readonly file: string;
  /** `Content-Type`. */
  readonly type: string;
  /** Subresource Integrity value for the tag (`sha384-...`). */
  readonly integrity: string;
  readonly body: string;
}

/** Where the assets are served (ADR-0022). */
export const ASSET_BASE: '/assets' = '/assets';
/** Hashed names never change content: cache for a year, never revalidate. */
export const ASSET_CACHE_CONTROL: 'public, max-age=31536000, immutable' =
  'public, max-age=31536000, immutable';

export const ASSETS: Readonly<Record<'css' | 'js', StaticAsset>> = GENERATED_ASSETS;

export const assetHref = (asset: StaticAsset): string => `${ASSET_BASE}/${asset.file}`;

const BY_PATH: ReadonlyMap<string, StaticAsset> = new Map(
  Object.values(ASSETS).map((a) => [assetHref(a), a]),
);

/**
 * The response for `pathname` when it is exactly the path of one published asset, otherwise `undefined` (the caller then
 * answers 404). The lookup is an exact map hit: nothing is resolved, decoded or joined, so no path can escape it.
 */
export function assetResponse(pathname: string): Response | undefined {
  const asset = BY_PATH.get(pathname);
  if (asset === undefined) return undefined;
  return new Response(asset.body, {
    status: 200,
    headers: {
      'Content-Type': asset.type,
      'Cache-Control': ASSET_CACHE_CONTROL,
      'X-Content-Type-Options': 'nosniff',
      'Permissions-Policy': PERMISSIONS_POLICY,
      'Cross-Origin-Resource-Policy': 'same-origin',
    },
  });
}
