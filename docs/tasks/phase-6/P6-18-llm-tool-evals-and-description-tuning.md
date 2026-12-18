---
id: P6-18
title: LLM tool evals and description tuning
status: done
priority: high
depends: [P6-15]
adr: []
---

## Scope

Tool-selection evals on two models over the full catalogue; tune descriptions from the misses; keep `eval:router` as the free gate.

## Acceptance

- [x] Eval report committed (docs/dev/evals.md, two models); no regression in router eval (0.986 / 1)
- [x] `pnpm eval:llm`: Claude API or any OpenAI-compatible endpoint, model chosen at run time; routing and hostile parts
