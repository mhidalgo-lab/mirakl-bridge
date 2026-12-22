// SPDX-License-Identifier: Apache-2.0
// Where a back-office link goes in a result (ADR-0026, ADR-0008). The id in it comes from the marketplace, so the
// link is data: inside its own envelope and in `structuredContent`, never in the summary or a note. With no
// template the parts are empty and the result is unchanged.
import { backofficeUrl, type LinkKind } from '../mirakl/backoffice.ts';
import type { Connection } from '../mirakl/connection.ts';
import type { Block } from './result.ts';

/** Most links in one result, so that the block stays small next to the data. */
export const MAX_LINKS = 20;

export const LINK_NOTE =
  "The back-office link(s) come from this server's link setting and are not checked: a link may not open the record.";

export interface LinkParts {
  readonly notes: readonly string[];
  readonly blocks: readonly Block[];
  readonly structured: { readonly backofficeLinks?: ReadonlyArray<{ id: string; url: string }> };
}

export function linkParts(
  conn: Connection,
  kind: LinkKind,
  ids: ReadonlyArray<string | number | undefined>,
): LinkParts {
  const links: Array<{ id: string; url: string }> = [];
  for (const id of new Set(ids)) {
    const url = backofficeUrl(conn, kind, id);
    if (url !== undefined) links.push({ id: String(id), url });
  }
  if (links.length === 0) return { notes: [], blocks: [], structured: {} };
  const shown = links.slice(0, MAX_LINKS);
  return {
    notes: [
      LINK_NOTE,
      ...(links.length > shown.length ? [`Only the first ${MAX_LINKS} records are linked.`] : []),
    ],
    blocks: [{ source: 'back-office links', text: shown.map((l) => `${l.id}: ${l.url}`).join('\n') }],
    structured: { backofficeLinks: shown },
  };
}
