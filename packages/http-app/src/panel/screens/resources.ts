// SPDX-License-Identifier: Apache-2.0
// Panel screens: resources (ADR-0022). Routes go behind the guards of `../middleware.ts`.
import type { Hono } from 'hono';
import type { AppVariables } from '../../mcp.ts';
import type { PanelGuards, PanelKit } from '../middleware.ts';

export function registerResourcesScreens(
  _app: Hono<{ Variables: AppVariables }>,
  _kit: PanelKit,
  _g: PanelGuards,
): void {}
