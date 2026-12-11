# ADR-0006: Operator and seller credentials; roles per tool

- Status: accepted
- Date: 2026-12-11

## Context

Mirakl has two API audiences. A shop (seller) credential sees one shop; an operator credential sees the marketplace
and has extra filters and APIs. Teams use both, often at once (an operator team and several sellers, or a seller with
several shops).

## Decision

- A connection has a role, `operator` or `seller`, and an auth kind: `api-key` (raw `Authorization`), `bearer`
  (token) or `oauth2` (client credentials, operator only).
- Every tool and every operation declares the roles it supports. The registry offers a tool only when a configured
  connection has one of its roles; tools refuse operator-only arguments on seller connections before calling Mirakl.
- OAuth tokens are cached per credential, completed values only, until one minute before expiry; a 401 forgets the
  token.

## Consequences

A seller-only setup sees a smaller catalogue (no `list_shops`). Write capabilities (later) will add per-role
approval rules.
