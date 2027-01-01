// SPDX-License-Identifier: Apache-2.0
// `/w/<slug>/mcp`: authentication (P2-05), limits (P2-07), the per-request MCP server (ADR-0005), audit (P2-08) and
// pass-through keys (P2-14). Every request builds its own server from its own resolved access: nothing is shared
// between requests except `services` (counters and completed cache values, L-201) and the immutable tool catalogue.

import {
  bearerToken,
  hashToken,
  insufficientScope,
  isLive,
  oauthSecretKind,
  passThroughSecret,
  ResolveError,
  resolveAccess,
  timingSafeEqualHex,
  tokenKind,
  writesEnabled,
  wwwAuthenticate,
} from '@mirakl-bridge/auth';
import {
  availablePrompts,
  budgetCeiling,
  buildMcpServer,
  CORE_TOOLS,
  newRequestId,
  redact,
  requestScopeOf,
  type SharedServices,
  type TelemetrySource,
  type ToolCallEvent,
  type ToolDefinition,
  ToolRegistry,
  TtlCache,
} from '@mirakl-bridge/core';
import type { AccessRow, NewAuditRecord } from '@mirakl-bridge/storage';
import { createMcpHandler } from '@modelcontextprotocol/server';
import type { Context } from 'hono';
import {
  appendAudit,
  protocolAuditRow,
  toolAuditRow,
  unofferedPromptCalls,
  unofferedPromptRow,
  unofferedToolCalls,
  unofferedToolRow,
} from './audit.ts';
import { instancePolicyProblems } from './boot.ts';
import { HttpCode } from './codes.ts';
import { type AppDeps, deploymentWrites } from './deps.ts';
import { errorResponse, retryAfterSeconds, unauthorized } from './http.ts';
import { createLineThrottle, suppressedField } from './line-throttle.ts';
import { oauthServed } from './oauth/settings.ts';
import type { PanelSession } from './panel/context.ts';
import { auditQuotaRefusal, openQuota, type QuotaGate } from './quotas.ts';
import { capResponse, clientBucket } from './security.ts';
import { toolContext } from './services.ts';
import { storageWriteApprovals } from './writes.ts';

const WINDOW_MS = 60_000;
/** One `authenticated` line per device token in this time, per process. */
const AUTH_LINE_MS = 10 * WINDOW_MS;
/** How long after a request that was cut off its tool call may still report what it did (ADR-0029). */
const LATE_RECORD_MS = 5_000;
const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/;
/** The caller's own Mirakl key: visible ASCII of the characters keys and tokens use, 512 at most. */
const PASS_THROUGH_RE = /^[A-Za-z0-9._~+/=:-]{1,512}$/;
export const PASS_THROUGH_HEADER = 'x-mirakl-authorization';

/** An SDK error can quote a header or the body of the request: printable ASCII only, and short. */
function sdkError(error: Error): { name: string; message: string } {
  return {
    name: error.name,
    message: redact(error.message)
      .replace(/[^\x20-\x7e]/g, '?')
      .slice(0, 300),
  };
}

/**
 * `signal`: the request's abort signal. `session`: the signed-in person of a panel route, set by `requireSession`
 * (only read it after that guard).
 */
export type AppVariables = { signal: AbortSignal; session: PanelSession };

/**
 * One request's telemetry. A call cut off by the request time limit reports only after it has unwound, which is after
 * the route is done: `finish` then returns an export that waits for that record, for a bounded time.
 */
function requestTelemetry(source: TelemetrySource) {
  const scope = source.scope();
  let arrived: () => void = () => undefined;
  const record = new Promise<void>((resolve) => {
    arrived = resolve;
  });
  return {
    observer: {
      toolCall(call: Parameters<typeof scope.observer.toolCall>[0]) {
        scope.observer.toolCall(call);
        arrived();
      },
    },
    finish(cutOff: boolean): Promise<void> | undefined {
      if (!cutOff) return scope.done();
      let timer: ReturnType<typeof setTimeout> | undefined;
      const late = new Promise<void>((resolve) => {
        timer = setTimeout(resolve, LATE_RECORD_MS);
      });
      return Promise.race([record, late]).then(() => {
        clearTimeout(timer);
        return scope.done();
      });
    },
  };
}

/**
 * What a task's result was computed under. A caller whose role, credential, shop list, data switches or tools changed
 * since no longer finds the task.
 */
async function taskScope(
  access: Awaited<ReturnType<typeof resolveAccess>>,
  tools: readonly ToolDefinition[],
): Promise<string> {
  const c = access.connection;
  return hashToken(
    JSON.stringify([
      c.role,
      c.apiBase,
      c.credentialId,
      c.shopId ?? null,
      c.locale ?? null,
      c.shopAllowlist === undefined ? null : [...c.shopAllowlist].sort((a, b) => a - b),
      c.customerData === true,
      c.accounting === true,
      tools
        .filter((t) => t.kind === 'read')
        .map((t) => t.name)
        .sort(),
    ]),
  );
}

/** Immutable after this call: definitions only (never request data), so one catalogue serves every request. */
export function buildCatalogue(): ToolRegistry {
  const registry = new ToolRegistry();
  for (const tool of CORE_TOOLS) registry.register(tool);
  return registry;
}

function unavailable(): Response {
  return errorResponse(503, HttpCode.WorkspaceUnavailable, 'This workspace is not available right now.', {
    hint: 'Tell the administrator of this server.',
  });
}

function missingPersonalKey(): Response {
  return errorResponse(
    503,
    HttpCode.WorkspaceUnavailable,
    'You have not stored your own key for this workspace yet.',
    {
      hint: 'Sign in to this server and store your Mirakl key at /account/keys, then try again.',
    },
  );
}

function busy(): Response {
  return errorResponse(
    503,
    HttpCode.ServerBusy,
    'This server could not complete the check for your request.',
    {
      hint: 'Try again in a few seconds.',
      headers: { 'retry-after': '5' },
    },
  );
}

/** The JSON-RPC answer to a body that is not JSON, as the SDK words it. */
function parseError(): Response {
  return new Response(
    JSON.stringify({
      jsonrpc: '2.0',
      id: null,
      error: { code: -32700, message: 'Parse error: the request body is not valid JSON' },
    }),
    { status: 400, headers: { 'content-type': 'application/json; charset=utf-8' } },
  );
}

export function mcpRoute(deps: AppDeps, services: SharedServices, catalogue: ToolRegistry) {
  const { storage, config, clock, logger } = deps;
  // Completed values only: when a token was last touched by this process.
  const touched = new TtlCache<true>({ max: 5_000, ttlMs: WINDOW_MS, clock });
  const announced = new TtlCache<true>({ max: 5_000, ttlMs: AUTH_LINE_MS, clock });
  const sayRefused = createLineThrottle(clock);

  const refuse = async (
    reason: string,
    address: string | undefined,
    slug: string,
    challenge: string | undefined,
    row?: AccessRow,
  ): Promise<Response> => {
    // The reason is for the operator's log, never for the client: every refusal answers the same way.
    // One line a minute per reason and client, so that hammering cannot flood the log. The slug is the caller's text
    // and may be anything, a token pasted into the address included: only a well-formed workspace name is written.
    const held = sayRefused(`${reason}|${clientBucket(address) ?? 'route'}`);
    if (held !== undefined)
      logger.info('request refused', {
        reason,
        workspace: SLUG_RE.test(slug) ? slug : '(invalid)',
        ...(address === undefined ? {} : { address }),
        ...suppressedField(held),
      });
    const now = clock.now();
    try {
      // Only a real client address counts failures towards a lock-out. Without one (a proxy the host does not know,
      // loopback, private) nothing is blocked: a shared bucket would let one client lock everybody out.
      const bucket = clientBucket(address);
      if (bucket !== undefined) {
        const key = `af:${bucket}`;
        const hit = await storage.limits.hit(key, config.rateLimits.authFailuresPerMinute, WINDOW_MS, now);
        if (!hit.allowed) await storage.limits.setBackoff(key, hit.resetAt);
      }
      // At most one `token.refused` row per client address (one shared key for the route when there is none; never a value from the request) and minute: anonymous
      // failures must not flood storage. The row has no count field (schema); the log line above carries one.
      const auditKey = `ar:${bucket ?? 'route'}`;
      if ((await storage.limits.hit(auditKey, 1, WINDOW_MS, now)).allowed) {
        const audit: NewAuditRecord = {
          at: now,
          kind: 'auth',
          action: 'token.refused',
          outcome: 'refused',
          errorCode: HttpCode.Unauthenticated,
          ...(row === undefined
            ? {}
            : { userId: row.user.id, tokenId: row.token.id, workspaceId: row.workspace.id }),
        };
        await appendAudit(storage, logger, audit);
      }
    } catch (error) {
      logger.error('could not record a refusal', { error });
    }
    return challenge === undefined ? unauthorized() : unauthorized(challenge);
  };

  return async (c: Context<{ Variables: AppVariables }>): Promise<Response> => {
    const req = c.req.raw;
    const slug = c.req.param('slug') ?? '';
    const address = deps.clientAddress?.(req, c.env);
    const now = clock.now();

    try {
      // A client address that failed too often is refused before any token lookup, so guessing gets nothing.
      const bucket = clientBucket(address);
      if (bucket !== undefined) {
        const until = await storage.limits.backoffUntil(`af:${bucket}`, now);
        if (until !== undefined && until > now)
          return errorResponse(429, 'MB_RATE_LIMITED', 'Too many failed attempts from this address.', {
            hint: `Wait ${retryAfterSeconds(until, now)} s before trying again.`,
            headers: { 'retry-after': String(retryAfterSeconds(until, now)) },
            fields: { limit: 'authentication', retryAfterSeconds: retryAfterSeconds(until, now) },
          });
      }
    } catch (error) {
      logger.error('limit store unavailable', { error });
      return busy();
    }

    const token = bearerToken(req.headers.get('authorization'));
    // While OAuth is served every 401 names where to start (RFC 9728); `error` only says a token was presented.
    const served = oauthServed(config);
    const challenge = served
      ? wwwAuthenticate(new URL(config.publicUrl).origin, slug, { invalidToken: token !== undefined })
      : undefined;
    const isOAuthAccess = served && token !== undefined && oauthSecretKind(token) === 'access';
    if (token === undefined || (tokenKind(token) !== 'device' && !isOAuthAccess) || !SLUG_RE.test(slug))
      return refuse('malformed credentials or workspace name', address, slug, challenge);
    const hash = await hashToken(token);
    let row: AccessRow | undefined;
    try {
      row = isOAuthAccess
        ? await storage.oauth.access(hash, slug, now)
        : await storage.access(hash, slug, now);
    } catch (error) {
      logger.error('access lookup failed', { error });
      return busy();
    }
    if (row === undefined)
      return refuse('no live token, enabled user and grant for this workspace', address, slug, challenge);
    // An OAuth access token is found through `oauth_tokens`; the device row's own hash is one nobody holds.
    if (
      row.token.kind !== 'device' ||
      !isLive(row.token, now) ||
      (isOAuthAccess ? row.token.oauthClientId === undefined : !timingSafeEqualHex(row.token.hash, hash)) ||
      row.workspace.slug !== slug ||
      row.user.disabledAt !== undefined
    )
      return refuse('inconsistent access row', address, slug, challenge, row);

    // Authenticated from here on. Pass-through (P2-14).
    const passThrough = row.workspace.mode === 'pass-through';
    const keyHeader = req.headers.get(PASS_THROUGH_HEADER);
    if (!passThrough && keyHeader !== null)
      return errorResponse(
        400,
        HttpCode.PassThroughNotAllowed,
        'This workspace does not take a Mirakl key from the caller.',
        {
          hint: 'Remove the X-Mirakl-Authorization header: this workspace uses a credential stored on the server.',
        },
      );
    if (passThrough && !config.passThrough) return unavailable();
    if (passThrough && (keyHeader === null || !PASS_THROUGH_RE.test(keyHeader)))
      return refuse('missing or malformed pass-through key', address, slug, challenge, row);

    // Per-device then per-user limits, before anything is built (P2-07).
    const userId = row.user.id;
    try {
      for (const [limit, key, max] of [
        ['device', `d:${row.token.id}`, config.rateLimits.perDevicePerMinute],
        ['person', `u:${userId}`, config.rateLimits.perUserPerMinute],
      ] as const) {
        const hit = await storage.limits.hit(key, max, WINDOW_MS, now);
        if (hit.allowed) continue;
        const wait = retryAfterSeconds(hit.resetAt, now);
        // One audit row per token and minute, so a client that keeps hammering cannot flood the log.
        if ((await storage.limits.hit(`ra:${row.token.id}`, 1, WINDOW_MS, now)).allowed)
          await appendAudit(storage, logger, {
            at: now,
            kind: 'auth',
            action: 'rate.refused',
            outcome: 'refused',
            userId,
            tokenId: row.token.id,
            workspaceId: row.workspace.id,
            errorCode: 'MB_RATE_LIMITED',
            ...(passThrough ? { passThrough: true } : {}),
          });
        return errorResponse(
          429,
          'MB_RATE_LIMITED',
          limit === 'device'
            ? 'This device made too many requests this minute.'
            : 'You made too many requests this minute, across all your devices.',
          {
            hint: `Wait ${wait} s and try again.`,
            headers: { 'retry-after': String(wait) },
            fields: { limit, retryAfterSeconds: wait },
          },
        );
      }
    } catch (error) {
      // Fail closed: a request whose limits cannot be checked is not served.
      logger.error('limit store unavailable', { error });
      return busy();
    }

    // One JSON-RPC message per request (the current protocol revision has no batching). A batch would make one request
    // worth many calls and walk around the per-request limits above, so any array body is refused, a one-element one
    // included (simpler than unwrapping it and answering in the same shape). The body was capped by the app already.
    // The body is read and parsed once, here; the SDK gets the parsed value (P3-13).
    let parsedBody: unknown;
    let rawBody: string | undefined;
    if (req.method === 'POST') {
      rawBody = await req.text();
      try {
        parsedBody = JSON.parse(rawBody);
      } catch {
        // Never handed on: the SDK would decode and parse the text again, more leniently than we do (it drops a
        // byte-order mark), and a body we could not read skipped the batch refusal and the checks below.
        return parseError();
      }
      if (Array.isArray(parsedBody))
        return errorResponse(
          400,
          'MB_INPUT_INVALID',
          'Send one JSON-RPC message per request: batches are not accepted.',
          { hint: 'Send each message in its own POST.' },
        );
    }

    // At most once a minute per token and process; never fails the request.
    if (touched.get(row.token.id) === undefined) {
      touched.set(row.token.id, true);
      try {
        await storage.tokens.touch(row.token.id, now);
      } catch (error) {
        logger.warn('could not record token use', { error });
      }
    }

    let access: Awaited<ReturnType<typeof resolveAccess>>;
    try {
      access = await resolveAccess(row, deps.keyring, {
        now,
        deploymentWrites: deploymentWrites(config),
        ...(passThrough ? { passThroughKey: passThroughSecret(keyHeader as string) } : {}),
      });
      if (instancePolicyProblems(deps, row.instance).length > 0)
        throw new ResolveError('invalid-connection', 'The instance is outside this server’s policy.');
    } catch (error) {
      logger.error('workspace cannot be served', {
        workspace: slug,
        code: error instanceof ResolveError ? error.code : 'unseal-or-policy',
      });
      if (error instanceof ResolveError && error.code === 'missing-personal-key') return missingPersonalKey();
      return unavailable();
    }

    // Back-office links are a setting of the deployment, by the role of the credential (ADR-0026).
    const links = config.backofficeLinks?.[access.connection.role];
    const connection =
      links === undefined ? access.connection : { ...access.connection, backofficeLinks: links };

    // An OAuth2 connection may have to exchange its token first, and the exchange spends one request of the call budget
    // without being part of any tool's declared cost (ADR-0009). Keep one request back so that every tool offered can
    // finish even when the token cache is cold.
    const { maxCost: toolCostCeiling, budgetReason } = budgetCeiling(
      config.limits.callBudget,
      access.connection.auth.kind === 'oauth2',
      config.budgetReason,
    );
    const selection = {
      groups: access.groups,
      roles: [access.connection.role],
      maxCost: toolCostCeiling,
      shopScoped: access.shopScoped,
      writes: access.writes,
    };
    const selected: ToolDefinition[] = catalogue.select(selection);
    // A host may cap what a write tool can cost (the Worker: the write path adds D1 queries to the call).
    const writeCeiling = config.writes?.maxCost;
    const tooCostly = (t: ToolDefinition): boolean =>
      writeCeiling !== undefined && t.kind !== 'read' && t.cost > writeCeiling;
    const tools: ToolDefinition[] = selected.filter((t) => !tooCostly(t));
    const hidden = [
      ...catalogue.hiddenByBudget(selection).map((t) => t.name),
      ...selected.filter(tooCostly).map((t) => t.name),
    ];
    const requestId = newRequestId(deps.random);
    const pending: Promise<void>[] = [];
    const monitoring = deps.telemetry === undefined ? undefined : requestTelemetry(deps.telemetry);
    // Only what this one request can reach is built (one JSON-RPC message per request, batches refused above).
    const scope = requestScopeOf(parsedBody);

    // Quotas (ADR-0028): only a call to a tool this caller is offered counts; discovery, listing, prompts and
    // completion never do. No quota set: nothing is read or written.
    const called = scope?.method === 'tools/call' ? tools.find((t) => t.name === scope.tool) : undefined;
    let quota: QuotaGate | undefined;
    // Calls whose tool ran to its end, for the quota (a task's work ends after this request).
    const endOfCall = (event: ToolCallEvent): Promise<void> => {
      const audit = toolAuditRow(event, access, clock.now());
      return quota?.allowed
        ? quota.settle(event.upstreamRequests, audit)
        : appendAudit(storage, logger, audit);
    };
    if (called !== undefined) {
      try {
        quota = await openQuota(storage, logger, { row, tool: called }, clock.now());
      } catch (error) {
        // Fail closed: a call whose quota cannot be checked is not served.
        logger.error('quota store unavailable', { error });
        return busy();
      }
      if (quota?.allowed === false)
        await auditQuotaRefusal(
          storage,
          logger,
          { who: access, grantId: row.grant.id, tool: called.name, requestId },
          clock.now(),
        );
    }
    // A successful authentication that calls no tool leaves no audit row: say so in the log (ASVS 16.3.1), once in a
    // while per token. A line and not a row: clients list tools all day, and every row is a database write.
    if (called === undefined && announced.get(row.token.id) === undefined) {
      announced.set(row.token.id, true);
      logger.info('authenticated', { userId, authId: row.token.id, workspace: slug, requestId });
    }
    // Tasks (ADR-0030): bound to this person, token, grant, workspace and what the caller can reach right now. Never
    // for pass-through workspaces, whose key is not kept beyond the request.
    let taskEnded: ToolCallEvent | undefined;
    // A pass-through workspace has no stored credential.
    const stored = passThrough ? undefined : row.credential;
    const tasks =
      deps.tasks === undefined || stored === undefined
        ? undefined
        : deps.tasks.forRequest(
            {
              owner: {
                userId,
                tokenId: row.token.id,
                workspaceId: row.workspace.id,
                grantId: row.grant.id,
                scope: await taskScope(access, tools),
              },
              credential: { id: stored.id, ct: stored.sealed.ct },
              audit: access,
              requestId,
            },
            async () => {
              if (taskEnded !== undefined) await endOfCall(taskEnded);
            },
          );
    const handler = createMcpHandler(
      () =>
        buildMcpServer({
          tools,
          hiddenByBudget: hidden,
          ...(config.views === true ? { views: true } : {}),
          ...(config.outputSchemas === true ? { outputSchemas: true } : {}),
          ...(budgetReason === undefined ? {} : { budgetReason }),
          toolsAdvice: 'Ask a workspace admin to change the workspace groups or your grant.',
          ...(quota === undefined || quota.allowed ? {} : { callRefusal: { error: quota.error, requestId } }),
          contextFor: () =>
            toolContext(deps, services, [connection], {
              signal: c.get('signal'),
              callerKey: `u:${userId}`,
              ...(quota?.allowed ? { quota: quota.status } : {}),
              ...(access.writes
                ? {
                    writes: storageWriteApprovals({
                      storage,
                      config,
                      clock,
                      random: deps.random,
                      caller: {
                        userId,
                        tokenId: row.token.id,
                        workspaceId: row.workspace.id,
                        grantId: row.grant.id,
                      },
                      policy: access.approvalPolicy,
                    }),
                  }
                : {}),
            }),
          ...(tasks === undefined ? {} : { tasks: tasks.hosting }),
          onToolCall: (event) => {
            // A task's call ends after the response: its hosting records it then.
            if (tasks?.started() === true) taskEnded = event;
            else pending.push(endOfCall(event));
          },
          onProtocolCall: (event) => {
            pending.push(
              appendAudit(storage, logger, protocolAuditRow(event, access, clock.now(), requestId)),
            );
          },
          ...(scope === undefined ? {} : { scope }),
          ...(monitoring === undefined ? {} : { telemetry: monitoring.observer }),
        }),
      {
        onerror: (error) => logger.warn('mcp handler error', { requestId, error: sdkError(error) }),
        maxRequestBodySize: config.maxRequestBytes,
      },
    );

    // Calls to tools and prompts this caller is not offered never reach a handler: audit them here as refusals (P2-12). The body
    // was already capped by the app and parsed above.
    if (parsedBody !== undefined) {
      const offered = new Set(tools.map((t) => t.name));
      for (const name of unofferedToolCalls(parsedBody, offered))
        pending.push(appendAudit(storage, logger, unofferedToolRow(name, access, clock.now(), requestId)));
      const offeredPrompts = new Set(availablePrompts(tools.map((t) => t.name)).map((p) => p.id));
      for (const call of unofferedPromptCalls(parsedBody, offeredPrompts))
        pending.push(appendAudit(storage, logger, unofferedPromptRow(call, access, clock.now(), requestId)));
    }

    // A read-only OAuth token that calls a write tool every other switch would allow: 403 `insufficient_scope`, so the
    // client re-authorizes with `mirakl:write` (a new consent) instead of reconnecting (ADR-0024). Anything else that
    // is not offered stays the normal not-found.
    if (
      parsedBody !== undefined &&
      isOAuthAccess &&
      !row.token.writes &&
      writesEnabled({ ...row, token: { ...row.token, writes: true } }, deploymentWrites(config))
    ) {
      const offered = new Set(tools.map((t) => t.name));
      // Only a tool the step-up would really offer (role, shop scope, budget and write ceiling included): otherwise a
      // new consent would not help, and the answer stays not-found.
      const afterStepUp = new Set(
        catalogue
          .select({ ...selection, groups: [...new Set([...selection.groups, 'writes'])], writes: true })
          .filter((t) => t.kind !== 'read' && !tooCostly(t))
          .map((t) => t.name),
      );
      const wanted = unofferedToolCalls(parsedBody, offered).filter((n) => afterStepUp.has(n));
      if (wanted.length > 0) {
        await Promise.allSettled(pending);
        return errorResponse(403, 'MB_INSUFFICIENT_SCOPE', 'This token may not use write tools.', {
          hint: 'Authorize again with the scope "mirakl:read mirakl:write" and tick the box that allows changes.',
          headers: { 'www-authenticate': insufficientScope(new URL(config.publicUrl).origin, slug) },
        });
      }
    }

    // The SDK needs neither the device token nor the caller's Mirakl key: it never sees them.
    const headers = new Headers(req.headers);
    headers.delete('authorization');
    headers.delete(PASS_THROUGH_HEADER);
    headers.delete('content-length'); // the body below is the text read above, which may re-encode differently
    const forwarded = new Request(req.url, {
      method: req.method,
      headers,
      signal: c.get('signal'),
      ...(rawBody === undefined ? {} : { body: rawBody }),
    });
    try {
      const res = await capResponse(
        await handler.fetch(forwarded, parsedBody === undefined ? undefined : { parsedBody }),
        config.limits.maxResponseBytes,
        c.get('signal'),
      );
      // A call that was counted but never reached its tool (the protocol refused the request) made no upstream request:
      // give its reservation back. Not after a time-out, when the tool may still be running.
      // A task keeps its reservation until its work ends.
      if (quota?.allowed && tasks?.started() !== true && !c.get('signal').aborted)
        pending.push(quota.release());
      // Every call has finished by now (its answer is read to the end): wait for its audit rows.
      await Promise.allSettled(pending);
      return res;
    } finally {
      // Telemetry is never waited for: a Worker hands the export to the platform, a process sends it on its timer.
      const calling = scope?.method === 'tools/call' && tools.some((t) => t.name === scope.tool);
      const exporting = monitoring?.finish(calling && c.get('signal').aborted);
      if (exporting !== undefined) {
        try {
          c.executionCtx.waitUntil(exporting);
        } catch {
          // no execution context: the process keeps running
        }
      }
    }
  };
}
