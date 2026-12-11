# Testing

| Suite | Command | Needs |
|---|---|---|
| Unit, in-memory MCP, stdio e2e | `pnpm test` | nothing |
| Smoke test of the built CLI | `pnpm build && pnpm smoke:stdio` | nothing |
| Router eval (deterministic) | `pnpm eval:router` | nothing |
| Live suite | `pnpm test:live` | a test instance you may read |

## The fake instance

`packages/core/test/harness` holds `FakeMirakl`, an in-memory stand-in for a Mirakl instance and its authentication
server, over an invented marketplace ("Harbor Lane Market", shops "Pine & Pebble Outfitters", "Lumen Home Goods",
"Quiet Fern Studio"). It answers the operations the tools send, distinguishes operator and seller credentials,
pages with offsets and page tokens, serves CSV error reports, and can inject failures (`status`, `failFirst`,
`retryAfter`, `missing` paths) and hostile text (`poison`). `apps/cli/test/fake-server.ts` puts it behind a loopback
HTTP server for the stdio tests (`MB_TEST_ENDPOINT`).

Keep fixtures invented. Never paste real responses, ids, shop names or instance URLs (AGENTS.md rule 11).

## What every tool needs

- behaviour tests (answers, role refusals, paging, error paths) in `tools.test.ts`;
- its declared cost checked against recorded requests;
- an entry in `hostile.test.ts` (canary text stays inside the envelope);
- router eval cases.

## Live suite

`live/` runs a few read-only checks against a real test instance. It is skipped unless `MB_LIVE_URL` and
`MB_LIVE_API_KEY` are set (optionally `MB_LIVE_ROLE`, `MB_LIVE_ORDER_ID`). Its fetch only allows GET requests to the
configured instance's API. Assertions are about shape, never about a marketplace's data, and nothing returned is
printed. In CI it runs only on demand in the `live` environment, never on pull requests from forks.
