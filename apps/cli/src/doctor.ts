// SPDX-License-Identifier: Apache-2.0
// `mirakl-bridge doctor`: read-only. Loads the configuration, prints what each connection points at (never the
// secret), and checks each one with a health call and one authenticated read.
import { CORE_TOOLS, isMbError, type Logger } from '@mirakl-bridge/core';
import type { ServerConfig } from './config.ts';
import { contextFactory, type Services } from './stdio.ts';

export async function doctor(
  config: ServerConfig,
  services: Services,
  out: (line: string) => void,
): Promise<number> {
  const whoami = CORE_TOOLS.find((t) => t.name === 'whoami');
  if (whoami === undefined) throw new Error('whoami is not registered');
  const contextFor = contextFactory(config, { ...services, logger: services.logger as Logger });
  let failures = 0;
  out(
    `Configuration source: ${config.source}. Connections: ${config.connections.map((c) => c.name).join(', ')} (default ${config.defaultConnection}).`,
  );
  for (const conn of config.connections) {
    const ctx = { ...contextFor(), grantedTools: [] };
    try {
      const result = await whoami.handler({ connection: conn.name, probe: true } as never, ctx);
      const check = (result.structured as { check?: { status?: string; code?: string } } | undefined)?.check;
      out(
        `\n[${conn.name}] connection check: ${check?.status ?? 'unknown'}${check?.code ? ` (${check.code})` : ''}`,
      );
      out(result.text);
      if (check?.status !== 'ok') failures++;
    } catch (error) {
      failures++;
      out(
        `\n[${conn.name}] failed: ${isMbError(error) ? `${error.code}: ${error.message}` : 'internal error'}`,
      );
    }
  }
  return failures === 0 ? 0 : 1;
}
