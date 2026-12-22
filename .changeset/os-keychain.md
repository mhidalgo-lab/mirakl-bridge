---
'mirakl-bridge': minor
---

Keep a Mirakl key in the macOS Keychain, Windows Credential Manager or the Linux Secret Service with
`mirakl-bridge keychain store`, and use `keychain:<name>` where the configuration expects the secret. A stored key is
only released to the instance it was stored for.
