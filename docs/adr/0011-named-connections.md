# ADR-0011: Named connections; secrets as environment references

- Status: accepted
- Date: 2026-12-11

## Decision

- Environment mode builds one connection named `default` from `MB_URL` plus exactly one credential (`MB_API_KEY`,
  `MB_TOKEN` or `MB_OAUTH_CLIENT_ID` + `MB_OAUTH_CLIENT_SECRET`), with optional `MB_ROLE`, `MB_SHOP_ID`,
  `MB_LOCALE`.
- File mode (`MB_CONFIG`) defines several named connections (`connections:`), each with `url`, `role`, one of
  `apiKey`/`token`/`oauth`, optional `shopId` and `locale`. Secrets are only `${NAME}` references to
  environment variables; a literal secret is refused. `MB_CONNECTION` picks the default.
- Unknown `MB_*` names fail startup (names referenced by the file are known).
- Tools take an optional `connection` argument.

## Consequences

One process can serve an operator connection and several shops. Configuration files can be committed without
secrets.
