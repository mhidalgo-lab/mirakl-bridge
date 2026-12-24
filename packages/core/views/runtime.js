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

function capNote(total, shown = MAX_ROWS) {
  return total > shown ? el('p', 'muted', `First ${shown} of ${total} rows shown.`) : undefined;
}

/** A list that is still announced as one when its markers are styled away. */
function list(tag, className, ...items) {
  const node = el(tag, className, ...items);
  node.setAttribute('role', 'list');
  return node;
}

/** The one warning for a result that does not cover everything it was asked for. */
const incomplete = (text) =>
  el('p', 'warning', el('strong', '', 'Incomplete: not everything was read.'), ` ${text}`);

const STOPPED = 'The report stopped before it finished, so it says nothing about what it did not reach.';

/**
 * How much of a composite report was read, from its coverage rows: `gaps` when any part is not `read` (or none is
 * listed), `nothing` when no part was read even partly.
 */
function readingOf(coverage) {
  return {
    gaps: coverage.length === 0 || coverage.some((c) => c.status !== 'read'),
    nothing: coverage.every((c) => c.status !== 'read' && c.status !== 'partial'),
  };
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

/** Lists the result holds only in part (ADR-0037): the fields are ours, the numbers are counts. */
function cutSection(truncated) {
  if (!isObject(truncated)) return undefined;
  const parts = Object.entries(truncated)
    .filter(([, c]) => isObject(c))
    .map(([field, c]) => `${show(field)}: first ${show(c.shown)} of ${show(c.total)}`);
  if (parts.length === 0) return undefined;
  return el('p', 'warning', el('strong', '', 'Lists cut: not every row is shown.'), ` ${parts.join('; ')}.`);
}

function notesSection(notes) {
  if (!Array.isArray(notes) || notes.length === 0) return undefined;
  return el('section', '', heading(2, 'Notes'), ...notes.map((n) => el('p', 'muted', value(n))));
}

/**
 * Connects to the host and draws each tool result with `render(data)`, which returns nodes, or undefined for a result
 * that is not one it can draw. Messages are taken from the embedding window only, and only in the JSON-RPC shape the
 * MCP Apps specification gives. `report` is true for the composite reports, which warn when they stopped early.
 */
function start(title, render, { report = false } = {}) {
  const main = document.getElementById('view');
  // One live region that stays in the document, so that a screen reader hears each change.
  const live = el('p', 'muted');
  live.setAttribute('role', 'status');
  const content = el('div', '');
  main.replaceChildren(heading(1, title), live, content);
  const say = (text, className = 'muted') => {
    live.className = className;
    live.textContent = text;
  };
  const status = (text, ...nodes) => {
    content.replaceChildren(...nodes.filter(Boolean));
    say(text);
  };
  const stopped = () => (report ? incomplete(STOPPED) : undefined);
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
      status('The tool call failed. Read the text answer.', stopped());
      return;
    }
    // MCP Tasks (ADR-0030): a handle stands where the result will be.
    if (result.resultType === 'task' || typeof result.taskId === 'string') {
      if (result.status === 'cancelled' || result.status === 'failed')
        status('The task ended without a result. Read the text answer.', stopped());
      else status('The tool is running as a task: there is no result to draw yet.');
      return;
    }
    const data = result.structuredContent;
    try {
      const nodes = isObject(data) ? render(data) : undefined;
      if (nodes === undefined) {
        status('This result has nothing to draw. Read the text answer.');
        return;
      }
      content.replaceChildren(
        ...[cutSection(data.truncated), ...nodes, notesSection(data.notes)].filter(Boolean),
      );
      say('Result shown.', 'visually-hidden');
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
      if (id !== INITIALIZE_ID || connected) return;
      if (isObject(message.error)) {
        status('The MCP client refused to start this view. Read the text answer.');
        return;
      }
      if (!isObject(message.result)) return;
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
    // The host sends nothing of this kind before the handshake is done (specification, "Sandbox proxy").
    if (!connected) return;
    if (method === 'ui/notifications/tool-result') onResult(params);
    else if (method === 'ui/notifications/tool-cancelled') status('The tool call was cancelled.', stopped());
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
