// SPDX-License-Identifier: Apache-2.0
// The first owner by a one-time link (ADR-0021): `GET /admin/bootstrap` serves one self-contained page and
// `POST /admin/api/v1/bootstrap` turns a one-time code into the first owner and their admin token. The code is made
// by `pnpm cf:setup` and reaches the page in the URL fragment, so no server log or Referer ever sees it. Only the
// SHA-256 hash of the code and its expiry are stored (`settings` row `bootstrap.code`); claiming it is one
// atomic batch (storage `bootstrap.claim`: code, owner, token, audit), so it works once. Every refusal (wrong, used, expired, malformed, or an owner exists
// already) is the same 401 (L-210) and counts toward the authentication-failure limit of the client address.
import { hashToken, newToken } from '@mirakl-bridge/auth';
import { ErrorCode, newRequestId } from '@mirakl-bridge/core';
import type { Context, Hono } from 'hono';
import { z } from 'zod';
import type { AppDeps } from '../deps.ts';
import { recordAuthFailure, refuseBlockedAddress } from './api.ts';
import { AdminCode, ApiError, fromStorage, fromZod, isStorageError } from './errors.ts';
import { email, userName } from './schemas.ts';

/** A code is 32 random bytes in base64url, like a token without its prefix. */
export const BOOTSTRAP_CODE_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const MAX_BODY = 4096;
const JSON_TYPE = /^application\/json\s*(?:;\s*charset=utf-8)?$/i;

/** The request of `POST /bootstrap`: part of the public contract (ADR-0035). */
export const BootstrapBody = z.strictObject({ code: z.string().max(200), name: userName, email });

/** The one answer to every refusal of a code. Constant on purpose. */
function refusedCode(): ApiError {
  return new ApiError(401, AdminCode.Unauthenticated, 'This setup link is not valid.', {
    hint: 'It may have expired, been used, or been mistyped. Ask the administrator to run the setup again for a new link.',
  });
}

function errorBody(c: Context, err: ApiError, requestId: string): Response {
  if (err.retryAfterSeconds !== undefined) c.header('retry-after', String(err.retryAfterSeconds));
  c.header('x-request-id', requestId);
  const error: Record<string, string> = { code: err.code, message: err.message };
  if (err.hint !== undefined) error['hint'] = err.hint;
  return c.json({ error }, err.status as 400);
}

/** Registers `POST /bootstrap` on the admin API app (mounted at /admin/api/v1). */
export function bootstrapRoute(app: Hono, deps: AppDeps): void {
  app.post('/bootstrap', async (c): Promise<Response> => {
    const requestId = newRequestId(deps.random);
    const now = deps.clock.now();
    c.header('cache-control', 'no-store');
    const address = deps.clientAddress?.(c.req.raw, c.env);
    try {
      await refuseBlockedAddress(deps, address, now);
      const type = c.req.header('content-type');
      if (type === undefined || !JSON_TYPE.test(type))
        throw new ApiError(
          415,
          AdminCode.UnsupportedMedia,
          'The request body must be JSON with Content-Type: application/json.',
        );
      const text = await c.req.text();
      if (text.length > MAX_BODY)
        throw new ApiError(413, AdminCode.TooLarge, 'The request body is too large.');
      let json: unknown;
      try {
        json = JSON.parse(text);
      } catch {
        throw new ApiError(400, ErrorCode.InputInvalid, 'The request body is not valid JSON.');
      }
      const parsed = BootstrapBody.safeParse(json);
      // The fields are checked before the code is looked at, so a bad name never reveals whether a code is good and
      // never spends one.
      if (!parsed.success) throw fromZod(parsed.error);
      const { code, name } = parsed.data;
      const hash = BOOTSTRAP_CODE_PATTERN.test(code) ? await hashToken(code) : undefined;
      // One atomic batch: code, owner, admin token and audit rows are written together or not at all, so a failure
      // never leaves a spent code with no owner (or an owner with no token). A failure leaves the code usable.
      const token = newToken('admin', deps.random);
      let claimed: Awaited<ReturnType<typeof deps.storage.bootstrap.claim>>;
      if (hash === undefined) claimed = undefined;
      else {
        try {
          claimed = await deps.storage.bootstrap.claim(
            {
              hash,
              name,
              email: parsed.data.email,
              tokenHash: await hashToken(token),
              tokenExpiresAt: now + 30 * 24 * 60 * 60 * 1000,
              requestId,
            },
            now,
          );
        } catch (error) {
          deps.logger.error('the owner could not be created from the setup code', {
            requestId,
            error: error instanceof Error ? error.name : 'unknown',
          });
          throw new ApiError(
            500,
            ErrorCode.Internal,
            `The owner could not be created. Reference: ${requestId}.`,
            { hint: 'Nothing was changed and the link still works: try again.' },
          );
        }
      }
      if (claimed === undefined) {
        await recordAuthFailure(deps, address, now, requestId, 'bootstrap.refused');
        throw refusedCode();
      }
      deps.logger.info('first owner created through the setup link', { requestId });
      c.header('x-request-id', requestId);
      return c.json(
        {
          user: {
            id: claimed.user.id,
            name: claimed.user.name,
            email: claimed.user.email,
            role: claimed.user.role,
          },
          token,
          tokenExpiresAt: claimed.token.expiresAt,
        },
        201,
      );
    } catch (e) {
      if (e instanceof ApiError) return errorBody(c, e, requestId);
      if (isStorageError(e)) return errorBody(c, fromStorage(e), requestId);
      deps.logger.error('bootstrap request failed', {
        requestId,
        error: e instanceof Error ? e.name : 'unknown',
      });
      return errorBody(
        c,
        new ApiError(500, ErrorCode.Internal, `Internal error. Reference: ${requestId}.`),
        requestId,
      );
    }
  });
}

const PAGE_STYLE = `body{font:16px/1.5 system-ui,sans-serif;max-width:34rem;margin:3rem auto;padding:0 1rem;color:#1b1b1f}
label{display:block;margin:1rem 0 .25rem;font-weight:600}input{width:100%;box-sizing:border-box;padding:.5rem;font:inherit}
button{margin-top:1.25rem;padding:.55rem 1.1rem;font:inherit;cursor:pointer}pre{background:#f3f3f6;padding:.75rem;overflow-x:auto;white-space:pre-wrap;word-break:break-all}
#msg{color:#a4001f;min-height:1.5rem}`;

const PAGE_SCRIPT = `(function () {
  var code = location.hash.slice(1);
  history.replaceState(null, '', location.pathname);
  var form = document.getElementById('f');
  var msg = document.getElementById('msg');
  var done = document.getElementById('done');
  var out = document.getElementById('out');
  var button = document.getElementById('go');
  if (!/^[A-Za-z0-9_-]{43}$/.test(code)) {
    form.hidden = true;
    msg.textContent = 'This link is incomplete. Open the whole link the setup printed, including the part after the #.';
    return;
  }
  form.addEventListener('submit', function (event) {
    event.preventDefault();
    msg.textContent = '';
    button.disabled = true;
    var body = JSON.stringify({
      code: code,
      name: document.getElementById('name').value,
      email: document.getElementById('email').value
    });
    fetch('/admin/api/v1/bootstrap', {
      method: 'POST',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      headers: { 'content-type': 'application/json' },
      body: body
    }).then(function (res) {
      return res.json().then(function (json) { return { ok: res.ok, status: res.status, json: json }; });
    }).then(function (r) {
      if (!r.ok) {
        var e = r.json && r.json.error;
        msg.textContent = (e && e.message ? e.message : 'The request failed.') + (e && e.hint ? ' ' + e.hint : '');
        button.disabled = r.status === 401;
        if (r.status === 401) form.hidden = true;
        return;
      }
      code = '';
      form.hidden = true;
      out.textContent = 'MB_ADMIN_URL=' + location.origin + '\\nMB_ADMIN_TOKEN=' + r.json.token;
      done.hidden = false;
    }).catch(function () {
      msg.textContent = 'The server could not be reached. Try again.';
      button.disabled = false;
    });
  });
})();`;

function nonceFrom(bytes: Uint8Array): string {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
}

/** `GET /admin/bootstrap`: the page, with a per-request nonce for its one script and one style element. */
export function bootstrapPage(deps: AppDeps): Response {
  const nonce = nonceFrom(deps.random.bytes(16));
  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="referrer" content="no-referrer"><title>mirakl-bridge: create the first owner</title>
<style nonce="${nonce}">${PAGE_STYLE}</style></head><body>
<h1>Create the first owner</h1>
<p>This sets up the owner of this mirakl-bridge server. The link works once and only for a short time.</p>
<form id="f"><label for="name">Name</label><input id="name" name="name" autocomplete="name" required maxlength="200">
<label for="email">Email</label><input id="email" name="email" type="email" autocomplete="email" required maxlength="254">
<button id="go" type="submit">Create the owner</button></form>
<p id="msg" role="alert"></p>
<div id="done" hidden><h2>Your admin token</h2>
<p>Copy it now. It is shown once and cannot be recovered. Keep it in a password manager, then use these two variables with <code>mirakl-bridge admin</code>:</p>
<pre id="out"></pre></div>
<script nonce="${nonce}">${PAGE_SCRIPT}</script></body></html>`;
  return new Response(html, {
    status: 200,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'content-security-policy': `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
    },
  });
}
