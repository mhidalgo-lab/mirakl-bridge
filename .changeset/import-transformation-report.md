---
"mirakl-bridge": patch
---

`get_import_status` for product imports now reads the source-file error report when that is the only report Mirakl
has for the import (a file that could not be read), instead of asking for the line report and getting a 404. It no
longer asks for a report the status says does not exist.
