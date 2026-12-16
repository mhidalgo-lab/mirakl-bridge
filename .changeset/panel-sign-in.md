---
'mirakl-bridge': minor
---

Team server (`serve` and the Cloudflare Worker): people can sign in to a new web panel with Google, GitHub, a generic
OpenID Connect provider or Cloudflare Access. New settings: `MB_GOOGLE_CLIENT_ID`, `MB_GOOGLE_CLIENT_SECRET`,
`MB_GOOGLE_HOSTED_DOMAIN`, `MB_GITHUB_CLIENT_ID`, `MB_GITHUB_CLIENT_SECRET`, `MB_OIDC_ISSUER`, `MB_OIDC_CLIENT_ID`,
`MB_OIDC_CLIENT_SECRET`, `MB_OIDC_LABEL`, `MB_OIDC_SCOPES`, `MB_CF_ACCESS_TEAM`, `MB_CF_ACCESS_AUD`,
`MB_LOGIN_ALLOW_DOMAINS` (verified sign-ins from these email domains become members) and `MB_SESSION_IDLE_MINUTES` /
`MB_SESSION_MAX_HOURS`. A person signs in only if an admin created them (invitation, bound by verified email) or their
email domain is allowed; nobody becomes an admin or owner by signing in. A new command, `mirakl-bridge admin
setup-code`, prints a one-time code that makes the first owner after they sign in (on Workers, the code of the setup
link works the same way). Sessions are stored on the server, requests are protected against cross-site forgery, sensitive
actions ask for a recent sign-in again (Google and generic OpenID Connect need a fresh `auth_time`; Cloudflare Access
accepts a re-verified assertion), and panel requests and successful sign-ins are limited per person. A database
migration adds the `identities` and `sessions` tables. Without a provider configured nothing changes; stdio and device
tokens are unaffected. See the new admin panel guide.
