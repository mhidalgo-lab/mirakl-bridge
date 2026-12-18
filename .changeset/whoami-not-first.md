---
'mirakl-bridge': patch
---

The server instructions and the `whoami` description no longer suggest calling `whoami` before other tools: every tool uses the default connection when none is named. In model evals, assistants had been checking the connection first instead of answering the question.
