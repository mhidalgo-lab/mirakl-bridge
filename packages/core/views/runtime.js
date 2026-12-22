// SPDX-License-Identifier: Apache-2.0
// Shared script of the MCP Apps views (ADR-0033): the few host messages a view needs and DOM helpers.
// Rules: every value from a tool result reaches the page through textContent only; no markup parsing, no eval, no
// link or other URL made from data, no request of any kind; the only thing ever sent is to the host that embeds us.

const PROTOCOL_VERSION = '2026-01-26';
const INITIALIZE_ID = 'mb-view-initialize';
const MAX_ROWS = 200;
const MAX_CHARS = 1000;

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const rowsOf = (v) => (Array.isArray(v) ? v.filter(isObject) : []);

/** A value as display text. Only strings, numbers and booleans are shown; anything else is a dash. */
function show(v) {
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  if (typeof v !== 'string' || v === '') return '—';
  return v.length > MAX_CHARS ? `${v.slice(0, MAX_CHARS)}…` : v;
}

/** An element. `tag` and `className` are always our own constants; `children` are nodes or text. */
function el(tag, className, ...children) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  for (const child of children) {
    if (child === undefined || child === null) continue;
    node.append(typeof child === 'string' ? document.createTextNode(child) : child);
  }
  return node;
}

/** A value from the result, isolated so that right-to-left text cannot reorder ours. */
const value = (v) => el('span', 'value', show(v));

const heading = (level, text) => el(`h${level}`, '', text);

function capNote(total) {
  return total > MAX_ROWS ? el('p', 'muted', `First ${MAX_ROWS} of ${total} rows shown.`) : undefined;
}

/** A table with a caption and column headers; the first column heads its row. */
function table(caption, columns, rows) {
  const head = el('tr', '');
  for (const c of columns) {
    const th = el('th', c.number ? 'number' : '', c.label);
    th.scope = 'col';
    head.append(th);
  }
  const body = el('tbody', '');
  for (const row of rows.slice(0, MAX_ROWS)) {
    const tr = el('tr', '');
    columns.forEach((c, i) => {
      const cell = el(i === 0 ? 'th' : 'td', c.number ? 'number' : c.long ? 'long' : '', value(row[c.key]));
      if (i === 0) cell.scope = 'row';
      tr.append(cell);
    });
    body.append(tr);
  }
  const scroll = el(
    'div',
    'scroll',
    el('table', '', el('caption', '', caption), el('thead', '', head), body),
  );
  scroll.tabIndex = 0;
  scroll.setAttribute('role', 'region');
  scroll.setAttribute('aria-label', caption);
  return el('div', '', scroll, capNote(rows.length));
}

/** Coverage rows of a composite report: what was read and what was not. */
function coverageSection(rows) {
  if (rows.length === 0) return undefined;
  return el(
    'section',
    '',
    heading(2, 'What was read'),
    table(
      'Coverage',
      [
        { key: 'part', label: 'Part' },
        { key: 'status', label: 'Status' },
        { key: 'detail', label: 'Detail', long: true },
      ],
      rows,
    ),
  );
}

function notesSection(notes) {
  if (!Array.isArray(notes) || notes.length === 0) return undefined;
  return el('section', '', heading(2, 'Notes'), ...notes.map((n) => el('p', 'muted', value(n))));
}

/**
 * Connects to the host and draws each tool result with `render(data)`, which returns nodes. Messages are taken from
 * the embedding window only, and only in the JSON-RPC shape the MCP Apps specification gives.
 */
function start(title, render) {
  const main = document.getElementById('view');
  const draw = (...nodes) => main.replaceChildren(heading(1, title), ...nodes.filter(Boolean));
  const status = (text) => draw(el('p', 'muted', text));
  const host = window.parent;
  if (host === window) {
    status('This view only works inside an MCP client.');
    return;
  }
  status('Waiting for the result…');
  // The host's origin is unknown inside its sandbox, hence '*'. Nothing from a result is ever sent.
  const send = (message) => host.postMessage({ jsonrpc: '2.0', ...message }, '*');
  let connected = false;

  const applyContext = (context) => {
    if (!isObject(context)) return;
    if (context.theme === 'light' || context.theme === 'dark')
      document.documentElement.dataset.theme = context.theme;
  };
  const reportSize = () => {
    let last = 0;
    new ResizeObserver(() => {
      const height = Math.ceil(document.documentElement.getBoundingClientRect().height);
      if (height === last) return;
      last = height;
      send({ method: 'ui/notifications/size-changed', params: { height } });
    }).observe(document.body);
  };
  const onResult = (result) => {
    if (!isObject(result)) return;
    if (result.isError === true) {
      status('The tool call failed. Read the text answer.');
      return;
    }
    const data = result.structuredContent;
    if (!isObject(data)) {
      status('This result has nothing to draw. Read the text answer.');
      return;
    }
    try {
      draw(...render(data), notesSection(data.notes));
    } catch {
      status('This result could not be drawn. Read the text answer.');
    }
  };

  window.addEventListener('message', (event) => {
    if (event.source !== host) return;
    const message = event.data;
    if (!isObject(message) || message.jsonrpc !== '2.0') return;
    const { id, method, params } = message;
    if (method === undefined) {
      if (id !== INITIALIZE_ID || connected || !isObject(message.result)) return;
      connected = true;
      applyContext(message.result.hostContext);
      send({ method: 'ui/notifications/initialized', params: {} });
      reportSize();
      return;
    }
    if (typeof method !== 'string') return;
    if (id !== undefined) {
      if (typeof id !== 'string' && typeof id !== 'number') return;
      if (method === 'ping' || method === 'ui/resource-teardown') send({ id, result: {} });
      else send({ id, error: { code: -32601, message: 'Method not found' } });
      return;
    }
    if (method === 'ui/notifications/tool-result') onResult(params);
    else if (method === 'ui/notifications/tool-cancelled') status('The tool call was cancelled.');
    else if (method === 'ui/notifications/host-context-changed') applyContext(params);
  });

  send({
    id: INITIALIZE_ID,
    method: 'ui/initialize',
    params: {
      appInfo: { name: 'mirakl-bridge-view', version: '1' },
      appCapabilities: {},
      protocolVersion: PROTOCOL_VERSION,
    },
  });
}
