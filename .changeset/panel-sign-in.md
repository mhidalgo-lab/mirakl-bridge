---
'mirakl-bridge': minor
---

Team server: people can sign in to the server's web panel with Google, GitHub, a generic OpenID Connect provider or
Cloudflare Access (`MB_GOOGLE_*`, `MB_GITHUB_*`, `MB_OIDC_*`, `MB_CF_ACCESS_*`, `MB_LOGIN_ALLOW_DOMAINS`,
`MB_SESSION_IDLE_MINUTES`, `MB_SESSION_MAX_HOURS`). A new command, `mirakl-bridge admin setup-code`, prints a one-time
code that makes the first owner after they sign in. Sessions, CSRF protection and re-authentication for sensitive
actions are built in; nothing changes for stdio or for device tokens.
