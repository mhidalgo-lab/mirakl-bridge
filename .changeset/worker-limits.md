---
'mirakl-bridge': patch
---

On `mirakl-bridge serve`, a tool that costs more upstream requests than the call budget allows is hidden as before, and on a connection that authenticates with OAuth2 one request of the budget is now kept for the token exchange, so an offered tool can no longer run out of budget halfway. `whoami` says why tools are hidden (`budgetReason`).
