---
"mirakl-bridge": patch
---

`serve` and the local `admin` commands warn when the database file, or its `-wal` or `-shm` file, can be read or written by
other users of the host. Nothing is changed: a mode chosen on purpose stays.
