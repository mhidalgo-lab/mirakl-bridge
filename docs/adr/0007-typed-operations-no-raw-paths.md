# ADR-0007: Typed REST operations; no raw path tool

- Status: accepted
- Date: 2026-12-11

## Context

A generic "call any endpoint" tool is tempting and dangerous: it bypasses roles, budgets, read-only and output
shaping, and lets argument text choose the path.

## Decision

Every call uses an `Operation` from `mirakl/operations.ts`: code, method (GET only in v1), path template, roles and
declared parameters with types. `buildUrl` refuses undeclared parameters, operator-only parameters for sellers, path
values outside `[A-Za-z0-9_.:-]`, list items with commas or control characters and malformed dates. No tool takes a
path, URL or query string.

## Consequences

Adding an API means adding an operation and a tool, with tests. Answers stay bounded and shaped.
