---
'mirakl-bridge': patch
---

Panel hardening from the Phase 4 review: requests and successful sign-ins are limited per person across sessions;
re-authentication through Google and generic OIDC needs a fresh `auth_time` (and Cloudflare Access accepts a re-verified
assertion); generic OIDC and Access identities are bound with their issuer or team; the form-size cap counts the bytes
read; panel headers follow the decoded path; the last sign-in is recorded and sign-in and sign-out are `auth` audit rows;
re-authentication on a form returns to the form.
