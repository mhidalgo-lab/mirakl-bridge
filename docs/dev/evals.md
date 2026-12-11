# Evals

## Router eval (free, deterministic)

`pnpm eval:router` ranks the tools for each question in `scripts/evals/dataset.json` with BM25 over the tool names,
titles and descriptions (sentences that point at other tools are left out). It is not a model: it catches
descriptions that drift so far from the questions they answer that even lexical matching fails, and descriptions
that start to overlap. The score must not fall below `scripts/evals/baseline.json`; run with `--update` in the same
change that improves it.

Add two or three questions per new tool, written the way people ask ("why is order … stuck?", "which sellers sell
…?"), with invented ids only. `also` lists other tools that are a legitimate first step.

## Model evals (later)

A paid, manual eval that asks a real model to pick tools and answer from the fake instance, including hostile-text
scenarios, is planned before 1.0.
