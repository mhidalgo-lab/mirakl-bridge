---
'mirakl-bridge': minor
---

Team server: owners and admins can manage instances, credentials, workspaces and grants from the web panel
(`/admin/instances`, `/admin/credentials`, `/admin/workspaces`), under the same rules as the admin API. Adding or replacing a
key checks it against the instance first and never shows the secret again; turning on the customer-data or accounting
switch still needs an owner and a recent sign-in. Operator workspaces get a shop allowlist picker fed by the instance's
shop list. Workspaces can now also be created in `personal` mode (each person adds their own key).
