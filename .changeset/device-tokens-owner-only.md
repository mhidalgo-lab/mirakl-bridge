---
'mirakl-bridge': minor
---

Team server admin API and CLI, behaviour change: a device token for another person (`POST /admin/api/v1/tokens`,
`mirakl-bridge admin token create --user`) can now be created only by an owner, and on a `personal` workspace (bring your
own key) nobody can create one for another person; admins create device tokens for themselves only. A refused attempt
answers 403 and leaves a `refused` audit row. Scripts that used an admin token to hand out device tokens need an owner's
token. Also: at most 20 device tokens per person per hour (429 above), at most 10 personal-key checks per person per 10
minutes, token labels refuse bidi and other format characters, demoting an admin to member revokes their admin tokens,
revoked or expired tokens (and expired sessions) are purged after the audit retention, and the generic credential routes
(`/credentials`) list and act on shared credentials only (a personal key answers 404 there).
