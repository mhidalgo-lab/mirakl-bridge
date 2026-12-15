---
id: P3-13
title: CPU per call on Workers
status: done
priority: high
depends: [P3-09]
adr: []
---

## Scope

Bring the CPU of one tool call toward the Free plan's 10 ms per invocation, without changing any answer, count or
contract. Found by the staging bench of P3-09.

## Acceptance

- [x] Profiled per call; the largest costs named
- [x] Each request builds only what its JSON-RPC method can reach; the body is parsed once
- [x] Answers unchanged, errors included (test)
- [x] D1 and upstream counts unchanged (CI bench)
- [x] Re-measured on staging

## Done

A V8 profile of steady-state tool calls (`PROFILE=1 pnpm bench:worker -- profile.test.ts`, local only) showed:
- every request built the whole MCP server, with every granted tool, prompt and resource, to answer one message;
- the route parsed the body, then the SDK parsed it again;
- on Node, the SQLite driver compiled every statement on every call.

Changes:
- `buildMcpServer` takes a `scope` (`requestScopeOf(body)`, exported from core): a `tools/call` registers only the
  named tool, a `tools/list` only tools, a prompt or resource method only those. Anything else (`initialize`, `ping`,
  notifications, unknown methods) still gets the whole server, so capabilities and errors are the same.
  `packages/http-app/test/request-scope.test.ts` checks the answers to unknown tools, prompts, resources and
  completions, and the lists.
- The MCP route reads the body once and hands the parsed value to the SDK (`parsedBody`).
- `openSqliteDriver` keeps compiled statements by SQL text, bounded at 512 (the storage layer's SQL is a fixed set;
  values are always parameters).

Results:
- **CI bench (Node):** the sum over all tools dropped from 164 to 116 ms (−29%), with counts unchanged.
- **Staging (workerd, ten rounds):** p50 CPU dropped by 10–30%, and p95 by more. Simple tools went from 13–17 to
  11–13 ms; whoami from 20 to 18; reports from 34–45 to 28–37.

What remains is spread thin: the MCP SDK and its message validation, zod, WebCrypto, Hono, Request and Response objects.
Most of the gap between Node (4–6 ms a call) and workerd comes from code that has not been compiled yet: requests
spread over many isolates, so each one sees few of them. Caching opened secrets per isolate was considered and
rejected: it would keep plaintext keys in memory between requests for a saving of well under a millisecond.

Consequence: on the Free plan a simple tool call is close to the 10 ms limit, and reports go over it. The Cloudflare
guide recommends the Paid plan for regular team use and Free for trying the server out (P3-07).
