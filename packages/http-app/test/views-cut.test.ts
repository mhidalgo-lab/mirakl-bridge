// SPDX-License-Identifier: Apache-2.0
// ADR-0037: a view draws `structuredContent`, so it says when a list there holds only its first rows. The embedded
// script of each view is run against a minimal document.
import { runInNewContext } from 'node:vm';
import { VIEWS } from '@mirakl-bridge/core';
import { describe, expect, it } from 'vitest';

class Node {
  children: Node[] = [];
  style: Record<string, string> = {};
  dataset: Record<string, string> = {};
  className = '';
  #text = '';
  constructor(text = '') {
    this.#text = text;
  }
  get textContent(): string {
    return this.#text + this.children.map((c) => c.textContent).join('');
  }
  set textContent(value: string) {
    this.#text = value;
    this.children = [];
  }
  append(...nodes: Node[]): void {
    this.children.push(...nodes);
  }
  replaceChildren(...nodes: Node[]): void {
    this.children = nodes;
  }
  setAttribute(): void {}
  getBoundingClientRect(): { height: number } {
    return { height: 0 };
  }
}

/** What the view shows after the handshake and one tool result. */
function draw(html: string, structuredContent: unknown): string {
  const script = /<script>([\s\S]*)<\/script\b[^>]*>/i.exec(html)?.[1] as string;
  const main = new Node();
  let listen: (event: unknown) => void = () => {};
  const host = { postMessage: () => {} };
  runInNewContext(script, {
    window: {
      parent: host,
      addEventListener: (_: string, f: (event: unknown) => void) => {
        listen = f;
      },
    },
    document: {
      getElementById: () => main,
      createElement: () => new Node(),
      createTextNode: (t: string) => new Node(t),
      documentElement: new Node(),
      body: new Node(),
    },
    ResizeObserver: class {
      observe(): void {}
    },
  });
  const say = (message: object) => listen({ source: host, data: { jsonrpc: '2.0', ...message } });
  say({ id: 'mb-view-initialize', result: {} });
  say({ method: 'ui/notifications/tool-result', params: { structuredContent } });
  return main.textContent;
}

const DATA: Record<string, object> = {
  get_order: { orders: [], lines: [] },
  report_shop_health: { items: [], coverage: [] },
  report_import_triage: { items: [], groups: [], coverage: [] },
};

describe('views and cut lists', () => {
  for (const view of VIEWS) {
    it(`${view.tool} says which list was cut, and nothing when none was`, () => {
      const data = DATA[view.tool] as object;
      const cut = draw(view.html, { ...data, truncated: { items: { shown: 100, total: 200 } } });
      expect(cut).toContain('Lists cut: not every row is shown. items: first 100 of 200.');
      expect(draw(view.html, data)).not.toContain('Lists cut');
    });
  }
});
