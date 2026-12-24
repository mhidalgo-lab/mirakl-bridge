// SPDX-License-Identifier: Apache-2.0
// The elements of a built page, as a browser reads them. A pattern would not do: an attribute may hold the text of a
// script (the copy button of a code block does).
import { type DefaultTreeAdapterTypes, parse } from 'parse5';

export interface Element {
  /** In lower case. */
  readonly name: string;
  readonly attributes: ReadonlyMap<string, string>;
  /** The text directly inside: for a script or a style, its body. */
  readonly text: string;
}

export function elements(html: string): Element[] {
  const found: Element[] = [];
  const walk = (node: DefaultTreeAdapterTypes.Node): void => {
    if ('tagName' in node) {
      found.push({
        name: node.tagName.toLowerCase(),
        attributes: new Map(node.attrs.map((a) => [a.name.toLowerCase(), a.value])),
        text: node.childNodes.map((c) => ('value' in c ? c.value : '')).join(''),
      });
      if ('content' in node) walk(node.content);
    }
    if ('childNodes' in node) node.childNodes.forEach(walk);
  };
  walk(parse(html));
  return found;
}
