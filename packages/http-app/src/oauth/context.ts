// SPDX-License-Identifier: Apache-2.0
import type { ClientMetadataFetch } from '@mirakl-bridge/auth';
import type { Context, Hono } from 'hono';
import type { AppDeps } from '../deps.ts';
import type { AppVariables } from '../mcp.ts';
import type { PanelKit } from '../panel/middleware.ts';

export type OAuthApp = Hono<{ Variables: AppVariables }>;
export type OAuthCtx = Context<{ Variables: AppVariables }>;

/** What every OAuth route needs, made once per app. */
export interface OAuthKit {
  readonly deps: AppDeps;
  /** The issuer: the origin of the public URL. */
  readonly origin: string;
  readonly panel: PanelKit;
  readonly metadataFetch: ClientMetadataFetch;
}
