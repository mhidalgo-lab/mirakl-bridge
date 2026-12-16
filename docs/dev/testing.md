# Testing

| Suite | Command | Needs |
|---|---|---|
| Unit, in-memory MCP, stdio e2e | `pnpm test` | nothing |
| Smoke test of the built CLI | `pnpm build && pnpm smoke:stdio` | nothing |
| Router eval (deterministic) | `pnpm eval:router` | nothing |
| Browser suite for the panel (Playwright, Chromium) | `pnpm build && pnpm e2e` | `pnpm exec playwright install chromium` once; Docker only for the DAST scan |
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

## Instance spike

`pnpm spike:instance` checks the facts `RESEARCH.md` marks to-verify against a real instance, read-only. It reports
shape facts only (statuses, content types, rate-limit header names, field presence counts) and saves them to
`spikes/instance/results/` (gitignored). It is the way to use an instance whose data must not be published, such as
a client's staging instance (ADR-0015): run it locally, write conclusions in your own words, and add the instance
host and the client's names to `.denylist.local` first.

## Browser suite and DAST scan (`e2e/`)

`pnpm e2e` (after `pnpm build`) starts the built `serve` on a temp SQLite file with a master key, the fake marketplace and
a fake OpenID Connect provider on loopback ports (`MB_TEST_MODE=true`, which is the only way `serve` accepts an `http:`
loopback issuer), then runs `e2e/panel.spec.ts` in two Playwright projects against two fresh stacks: `js` and `nojs`
(`javaScriptEnabled: false`, proving the core flows work without JavaScript). The story runs from the setup code to a
member calling a tool with a device token. Every page is watched for console errors, warnings and CSP violations. Pass
Playwright options after `--` (`pnpm e2e -- --headed`); `--only-js` / `--only-nojs` pick one project. Traces of failures
land in `node_modules/.cache/e2e-results`.

`pnpm e2e:screenshots` also rewrites `docs/guide/img/panel/*.png` (fixed 1200 px viewport, dates, ids and addresses
replaced by fixed ones, invented data only, no token or key on screen). Commit the images when a screen changed.

`node e2e/stack.ts --serve --suite --info <file>` keeps that stack running after the suite and writes its addresses and
an owner session cookie to `<file>`; `node e2e/zap.ts <file>` then runs the OWASP ZAP baseline scan (official image,
pinned by digest) signed out and as the owner. `.github/workflows/dast.yml` does both weekly, on release and on demand;
`.zap/rules.tsv` lists the justified ignores, and any other alert fails the run. On Docker Desktop add
`--scan-host host.docker.internal` to `stack.ts` (a relay makes the host's loopback reachable); CI on Linux needs nothing.

## Live suite

`live/` runs a few read-only checks against a real test instance. It is skipped unless `MB_LIVE_URL` and one
credential are set (`MB_LIVE_API_KEY`, `MB_LIVE_TOKEN`, or `MB_LIVE_OAUTH_CLIENT_ID` + `MB_LIVE_OAUTH_CLIENT_SECRET`;
optionally `MB_LIVE_ROLE`, `MB_LIVE_SHOP_ID`, `MB_LIVE_ORDER_ID`). Its fetch only allows GET requests to the
configured instance's API. Assertions are about shape, never about a marketplace's data, and nothing returned is
printed. In CI it runs only on demand in the `live` environment, never on pull requests from forks, and only
against an instance that may be used publicly: never a client's (ADR-0015).
