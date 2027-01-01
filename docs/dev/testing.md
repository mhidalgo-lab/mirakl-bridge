# Testing

| Suite | Command | Needs |
|---|---|---|
| Unit, in-memory MCP, stdio e2e | `pnpm test` | nothing |
| OAuth end-to-end (SDK client) | `pnpm exec vitest run packages/http-app/test/e2e` (also in `pnpm test`) | nothing |
| OAuth on the Worker (workerd + D1) | `pnpm exec vitest run --project worker apps/worker/test/oauth.test.ts` | nothing |
| Smoke test of the built CLI | `pnpm build && pnpm smoke:stdio` | nothing |
| Router eval (deterministic) | `pnpm eval:router` | nothing |
| Model eval (manual, docs/dev/evals.md) | `pnpm eval:llm` | a Claude API account, or an OpenAI-compatible endpoint |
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

## Fuzzing

Property tests with [fast-check](https://fast-check.dev) run in the ordinary vitest projects (`pnpm test`), with a
small fixed number of runs. They take their lists from the registries, so a new tool or operation is covered without
touching them.

| File | Property |
|---|---|
| `packages/core/test/fuzz-url.test.ts` | every operation: any value is refused, or the URL keeps the origin, path shape and parameters |
| `packages/core/test/fuzz-tools.test.ts` | every tool: any JSON ends in a result or a typed refusal; refused arguments send nothing |
| `packages/core/test/fuzz-envelope.test.ts` | the untrusted-data envelope cannot be closed or forged |
| `packages/core/test/fuzz-redaction.test.ts` | secrets and the server's tokens never reach a log line |
| `apps/cli/test/fuzz-url-policy.test.ts` | instance and token URL policy, private addresses (oracle: Node's `BlockList`) |
| `packages/auth/test/oauth/fuzz.test.ts` | redirect URIs, client ids, client metadata and registration documents |
| `packages/http-app/test/fuzz-mcp-body.test.ts` | the body of the MCP route |

For a longer search multiply the runs with `FUZZ_SCALE`:

```sh
FUZZ_SCALE=20 pnpm exec vitest run fuzz
```

A failure prints `{ seed, path }` and the smallest counterexample. `FUZZ_SEED=<seed>` runs the same values again.
Turn a real finding into an ordinary test next to the control it belongs to, then fix it. The shared settings are in
`packages/core/test/fuzz.ts`.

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

## OAuth end-to-end (`packages/http-app/test/e2e/`)

`oauth-sdk-client.test.ts` runs the MCP TypeScript SDK's own client against the app: an `OAuthClientProvider` kept in
memory, the Streamable HTTP transport with `authProvider`, and the SDK's `auth()`. The transport's `fetch` is the app's
`request`, so no port is opened and the server clock (`p.clock`) can be moved to expire an access token or pass the
refresh grace window. The person is played by a `Browser` of the panel harness signed in through the fake identity
provider; the client metadata document comes from `FakeClients`. It covers CIMD, DCR with a confidential client, refresh,
concurrent refresh, replay and revocation. The SDK only accepts `https` client metadata addresses, so it uses
`https://client.example.test/meta.json`; the `http://127.0.0.1` test-mode addresses are tested in `oauth-authorize.test.ts`.
The file is also in the Worker project's shared suites, so it runs on D1 under workerd. `apps/worker/test/oauth.test.ts`
boots the Worker runtime with `MB_OAUTH` and `MB_OIDC_*` set and drives the flow over HTTP.

## Live suite

`live/` calls every read tool against a real test instance, in the order of `live/plan.ts`: each step takes its ids from
the answers before it. It is skipped unless it has a target:

- an instance, through this checkout: `MB_LIVE_URL` and one credential (`MB_LIVE_API_KEY`, `MB_LIVE_TOKEN`, or
  `MB_LIVE_OAUTH_CLIENT_ID` + `MB_LIVE_OAUTH_CLIENT_SECRET`; optionally `MB_LIVE_ROLE`, `MB_LIVE_SHOP_ID`,
  `MB_LIVE_ORDER_ID`, and `MB_LIVE_ACCOUNTING=true` for the accounting tool). Its fetch only allows GET requests to the
  configured instance's API;
- a deployed team server, over HTTP: `MB_LIVE_SERVER` (the workspace address, `https://<host>/w/<workspace>/mcp`) and
  `MB_LIVE_DEVICE_TOKEN`. The plan names read tools only.

Run it once with an operator and once with a seller credential. A step is **skipped with its reason**, never passed, when
the instance has nothing to read (no order, no thread), refuses the credential, or lacks an optional API: a skipped
step is not evidence. Assertions are about shape, never about a marketplace's data, and nothing returned is printed.
With `MB_LIVE_REPORT=<file>` the run adds a table of statuses to that file (version, commit, date, role, step, result; no
instance, id or value), which can be linked from the [launch checklist](launch-checklist.md).

`scripts/test/live-plan.test.ts` runs the plan on the fake marketplace and fails when a read tool has no step.

In CI the suite runs only on demand in the `live` environment, never on pull requests from forks, and only
against an instance that may be used publicly: never a client's (ADR-0015).
