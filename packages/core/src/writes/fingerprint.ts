// SPDX-License-Identifier: Apache-2.0
// The fingerprint binds an approval to one exact request and to what the person was shown (ADR-0024): tool,
// connection (name, credential, instance), operation, path, query and body, plus the preview's changes and the extra
// confirmations, as canonical JSON (object keys sorted), hashed with SHA-256. Planned again at execution, a request
// whose fingerprint differs from the approved one is refused: a changed body, and also a marketplace that moved under
// an unchanged body (a price that is now a large change, a new participant in a thread), asks again.
import type { WritePlan } from './types.ts';

/** JSON with object keys sorted at every depth; `undefined` members left out, as JSON.stringify does. */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(sortKeys(value));
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value).sort()) {
      const v = (value as Record<string, unknown>)[key];
      if (v !== undefined) out[key] = sortKeys(v);
    }
    return out;
  }
  return value;
}

/** The canonical request of a plan: what is hashed, and what a host stores for its records. */
export function canonicalRequest(tool: string, plan: WritePlan): Record<string, unknown> {
  return {
    tool,
    connection: plan.connection.name,
    credential: plan.connection.credentialId,
    instance: plan.connection.apiBase,
    operation: plan.operation.code,
    method: plan.operation.method,
    path: plan.operation.path,
    pathValues: plan.request.path ?? {},
    query: plan.request.query ?? {},
    body: plan.request.body ?? null,
  };
}

export async function fingerprint(tool: string, plan: WritePlan): Promise<string> {
  const shown = { changes: plan.changes, confirmations: plan.confirmations ?? [] };
  const bytes = new TextEncoder().encode(canonicalJson({ request: canonicalRequest(tool, plan), shown }));
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}
