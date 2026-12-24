---
"mirakl-bridge": minor
---

Team server sign-in (ADR-0039). Owners can end every panel session at once (Users page, `admin session end-all`,
`POST /admin/api/v1/sessions/end-all`). A Cloudflare Access re-authentication now needs a new Access login, not only a
valid assertion.

Check this before you upgrade, it can affect existing deployments: a generic OpenID Connect sign-in without `auth_time`
no longer counts as recent (ask your provider to send it, or use `mirakl-bridge admin`); a Google project that sends
`auth_time` now has an old Google login treated as old; and when Cloudflare Access reports no login time, sensitive
actions are refused with a page and a reason in the log. Another site can no longer start a sign-in. New optional settings: `MB_REAUTH_REQUIRE_PROOF`,
`MB_LOGIN_REQUIRE_AMR`, `MB_LOGIN_REQUIRE_ACR`. The OAuth consent page and error pages have a sign-out button.
