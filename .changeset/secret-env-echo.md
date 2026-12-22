---
'mirakl-bridge': patch
---

`--secret-env` no longer repeats its argument in an error. Given the secret itself instead of a variable's name (for
example `--secret-env "$TOKEN"`), `admin` printed it.
