---
"mirakl-bridge": patch
---

The team server counts failed admin and panel sign-ins of a public IPv6 client by its /64. Private addresses reported
through a trusted proxy are still counted one by one; loopback is never blocked. The admin request log lines now name the
user and token ids.
