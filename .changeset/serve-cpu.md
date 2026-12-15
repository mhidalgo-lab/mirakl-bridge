---
'mirakl-bridge': patch
---

`mirakl-bridge serve` uses less CPU per request: each request builds only the tools, prompts or resources its message can reach, reads its body once, and the SQLite storage reuses compiled statements. Answers are unchanged.
