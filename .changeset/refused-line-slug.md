---
"mirakl-bridge": patch
---

Security fix, team server: the `request refused` log line wrote the workspace name from the URL as the caller sent it.
A device token pasted into the address left most of itself (40 of its 47 characters) in the log, and control
characters reached the line. It now writes the name only when it is a well-formed workspace name, else `(invalid)`.

If anyone has pasted a token into the server address, revoke that token (`mirakl-bridge admin token revoke`) and
issue a new one. Old log lines keep what they hold: check who can read them.

The line is also written at most once a minute per reason and client address, with a `suppressed` count.
